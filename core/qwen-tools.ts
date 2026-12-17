import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  type Model,
  lazyStream,
  StreamingJsonParser,
  validateToolArguments,
} from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";

const profiles = new Set(["qwen2.5-coder:7b-t3", "qwen2.5-coder:14b-t3"]);
const allowed = new Set(["read", "bash", "edit", "write", "tool_search"]);
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const instruction = [
  "Use the structured response format for this request.",
  'To request a tool, output {"name":"bash","arguments":{"command":"pwd"},"type":"tool_call"} for a directory check. Use only the available tools.',
  'To reply to the user, output {"answer":"your response"}. Put any examples, code or JSON requested by the user inside the answer string.',
  "The tools give you real-time access to the local computer. For questions about current machine state, check it with an available tool before you answer. Use read for file contents, bash with pwd for the working directory, date for current time and uname for the OS. Follow permission and safety rules. For questions that do not require tools, answer directly. Once a tool returns the requested information, report the result without repeating the call.",
].join("\n");

// Use the exact tool definitions Pi sent for this request. Leave other providers,
// explicit output formats and tool-free requests alone.
function format(body: any) {
  if (
    body.response_format ||
    (body.tool_choice != null && body.tool_choice !== "auto") ||
    !body.tools?.length ||
    body.messages?.[0]?.role !== "system" ||
    typeof body.messages[0].content !== "string"
  )
    return;
  const tools = new Map<string, any>();
  for (const t of body.tools) {
    const fn = t.function;
    if (t.type !== "function" || !allowed.has(fn?.name) || fn.parameters?.type !== "object") return;
    tools.set(fn.name, { ...fn.parameters, additionalProperties: false });
  }
  const oneOf = [...tools].map(([name, parameters]) =>
    object({
      name: { type: "string", enum: [name] },
      arguments: parameters,
      type: { type: "string", enum: ["tool_call"] },
    }),
  );
  oneOf.push(object({ answer: { type: "string" } }));
  const [system, ...rest] = body.messages;
  const payload = {
    ...body,
    temperature: 0,
    messages: [{ ...system, content: system.content + "\n\n" + instruction }, ...rest],
    response_format: {
      type: "json_schema",
      json_schema: { name: "agent_response", strict: true, schema: { oneOf } },
    },
  };
  return { tools, payload };
}

// Stream answer strings only. A tool call needs a complete, validated structured
// response. Pi retains control of permissions, execution, and tool results.
async function* normalize(source: any, state: any, pi: ExtensionAPI, signal?: AbortSignal) {
  const parser = new StreamingJsonParser();
  let text = "";
  for await (const event of source) {
    if (!state.tools || event.type === "error" || event.type.startsWith("toolcall_")) {
      yield event;
      continue;
    }
    if (event.type === "start") {
      yield { ...event, partial: { ...event.partial, content: [] } };
    } else if (event.type === "text_delta") {
      parser.append(event.delta);
      const chunk = parser.snapshot();
      if (!chunk || typeof chunk !== "object" || !("answer" in chunk)) continue;
      const answer = chunk.answer;
      if (typeof answer !== "string" || !answer.startsWith(text) || answer.length === text.length)
        continue;
      const partial = { ...event.partial, content: [{ type: "text", text: answer }] };
      if (!text) yield { type: "text_start", contentIndex: 0, partial };
      yield { type: "text_delta", contentIndex: 0, partial, delta: answer.slice(text.length) };
      text = answer;
    } else if (event.type === "done") {
      const m = event.message;
      if (signal?.aborted) throw new Error("Request cancelled");
      if (m.stopReason === "toolUse" && m.content.every((b: any) => b.type === "toolCall")) {
        yield event;
        continue;
      }
      if (m.stopReason !== "stop" || m.content.length !== 1 || m.content[0].type !== "text")
        throw new Error("Incomplete Qwen response. No action taken.");
      const value = JSON.parse(m.content[0].text);
      if (
        typeof value?.answer === "string" &&
        Object.keys(value).length === 1 &&
        value.answer.startsWith(text)
      ) {
        const answer = value.answer;
        const message = { ...m, content: [{ type: "text", text: answer }] };
        if (!text) yield { type: "text_start", contentIndex: 0, partial: message };
        if (answer.length > text.length)
          yield {
            type: "text_delta",
            contentIndex: 0,
            partial: message,
            delta: answer.slice(text.length),
          };
        yield { type: "text_end", contentIndex: 0, partial: message, content: answer };
        yield { type: "done", reason: "stop", message };
        continue;
      }
      const parameters = state.tools.get(value?.name);
      const args = value?.arguments;
      if (
        text ||
        !parameters ||
        value.type !== "tool_call" ||
        Object.keys(value).length !== 3 ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args) ||
        !pi.getActiveTools().includes(value.name) ||
        Object.keys(args).some((k) => !Object.hasOwn(parameters.properties, k))
      )
        throw new Error("Invalid Qwen response. No action taken.");
      const call = {
        type: "toolCall" as const,
        id: "call_" + randomUUID().replaceAll("-", ""),
        name: value.name,
        arguments: args,
      };
      validateToolArguments({ name: call.name, description: "", parameters }, call);
      const message = { ...m, content: [call], stopReason: "toolUse", rawStopReason: "tool_calls" };
      yield {
        type: "toolcall_start",
        contentIndex: 0,
        partial: { ...message, content: [{ ...call, arguments: {} }] },
      };
      yield { type: "toolcall_delta", contentIndex: 0, partial: message, delta: JSON.stringify(args) };
      yield { type: "toolcall_end", contentIndex: 0, partial: message, toolCall: call };
      yield { type: "done", reason: "toolUse", message };
    }
  }
}

export default function qwenTools(pi: ExtensionAPI) {
  pi.registerProvider("ollama-vm", {
    api: "openai-completions",
    streamSimple(model, context, options) {
      // Pi dispatches this handler exclusively for the registered API.
      const chat = model as Model<"openai-completions">;
      if (!profiles.has(model.id)) return streamSimple(chat, context, options);
      const state: { tools?: Map<string, any> } = {};
      return lazyStream(
        model,
        async () => {
          const source = streamSimple(chat, context, {
            ...options,
            async onPayload(body: any, m) {
              const original = (await options?.onPayload?.(body, m)) ?? body;
              const request = format(original);
              state.tools = request?.tools;
              return request?.payload ?? original;
            },
          });
          return normalize(source, state, pi, options?.signal);
        },
        undefined,
        options?.signal,
      );
    },
  });
}
