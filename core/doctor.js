import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readEnvironmentHives, readUserEnv, readMachineEnv } from './env.js';
import { detectInstalled, offPathNote } from './providers.js';
import { accountScopedEnv, CLAUDE_CREDENTIAL_ENV_VARS, CREDENTIAL_ENV_VARS, PROVIDERS } from './accounts.js';
import { toEpochMs, readClaudeAccountIdentity } from './quota.js';
import { approvalFix, laneTokenIdentityMatches, laneTokenState } from './lane-tokens.js';
import { lendableClaudeAccounts, t3EnvironmentStatus } from './t3env.js';
import { cliLaunch } from './cli-launch.js';

const runFile = promisify(execFile);

const DAY = 24 * 60 * 60 * 1000;
const CLAUDE_AUTH_STATUS_ARGS = Object.freeze(['auth', 'status', '--json']);

/**
 * Build the deliberately fixed Claude status command without asking Node for a shell.
 * The launch shape, and the reasoning behind it, live in core/cli-launch.js; the status
 * arguments are constants rather than command input.
 */
export function claudeAuthStatusLaunch(executable = 'claude') {
  return cliLaunch(executable, CLAUDE_AUTH_STATUS_ARGS, { label: 'Claude' });
}

function scopesWith(name, env) {
  const hits = [];
  if (env.user(name)) hits.push('user');
  if (env.machine(name)) hits.push('machine');
  if (typeof env.process === 'function' && env.process(name)) hits.push('current process');
  return hits;
}

function readProcessEnv(name) {
  const wanted = String(name).toUpperCase();
  const hit = Object.entries(process.env).find(([key]) => key.toUpperCase() === wanted);
  return hit?.[1] ?? null;
}

/**
 * Whether a Claude login still works, from the two expiry stamps the vendor writes.
 *
 * These are very different things and reading the wrong one is useless. `expiresAt` is the
 * access token: hours long by design, refreshed silently on the next CLI use, and never
 * something to act on. `refreshTokenExpiresAt` is the login itself, and only that running
 * out means signing in again.
 *
 * This check used to read `expiresAt` and warn under thirty days, so it warned on every
 * account permanently and could not go green: an access token is always hours away. Signing
 * in again appeared to change nothing, because the fresh access token was hours away too.
 *
 * Exported so the distinction stays pinned by tests.
 */
export function claudeLoginState(oauth = {}, now = Date.now()) {
  const refresh = toEpochMs(oauth.refreshTokenExpiresAt);
  const access = toEpochMs(oauth.expiresAt);

  if (typeof refresh === 'number') {
    const left = refresh - now;
    if (left <= 0) {
      return { level: 'warn', detail: `Login expired ${fmtDate(refresh)}. Sign in again.` };
    }
    if (left < 7 * DAY) {
      return { level: 'warn', detail: `Login expires ${inWords(left)}, on ${fmtDate(refresh)}. Sign in again before then.` };
    }
    return { level: 'ok', detail: `Signed in, login valid until ${fmtDate(refresh)}` };
  }

  // Older credential files carry only the access token stamp. It says nothing about whether
  // the login survives, so report being signed in rather than inventing a warning.
  if (typeof access === 'number' && access - now <= 0) {
    return { level: 'ok', detail: 'Signed in. Access token has lapsed and refreshes on next use.' };
  }
  return { level: 'ok', detail: 'Signed in' };
}

/**
 * Claude's own record of a login the vendor refused to renew.
 *
 * When a refresh token comes back `invalid_grant`, Claude Code blanks both tokens and the
 * access expiry in place and leaves the rest of the record alone, so the file is left with a
 * refresh-token expiry still in the future. A working login carries at least one token, and a
 * login that merely ran out of road has a refresh expiry in the past, so neither can be read
 * this way.
 *
 * One other thing leaves the same marks: a login that moved to the system credential store,
 * where the metadata can outlive the copy in the file. That one is signed in and would be
 * accused of nothing. So this only ever describes a folder Claude itself has just called
 * signed out, which settles the difference; the shape alone is not enough and the caller is
 * the one who knows. Hence a returned sentence rather than a state of its own.
 *
 * Worth saying at all, because the usual cause is another program on the machine renewing the
 * same login and not saving what it got back. A refresh token works exactly once, so whatever
 * is left in the file is already dead and the next real run is what discovers it. Diagnosed
 * 2026-09-19, when a Stream Deck usage widget did this to all three Claude accounts over two
 * days; the plain "Not signed in" sent the search to Switchboard instead.
 */
export function claudeRenewalRefusal(oauth = {}, { fileWrittenAt = null, now = Date.now() } = {}) {
  const hasAccess = typeof oauth.accessToken === 'string' && oauth.accessToken.length > 0;
  const hasRefresh = typeof oauth.refreshToken === 'string' && oauth.refreshToken.length > 0;
  if (hasAccess || hasRefresh) return null;
  const refresh = toEpochMs(oauth.refreshTokenExpiresAt);
  if (typeof refresh !== 'number' || refresh <= now) return null;
  // A stamp from the future is a wrong clock or a restored folder, not a moment to report:
  // "Signed out at 8:51 PM" while it is 5:51 PM reads as nonsense and invites a wrong guess.
  const stamped = typeof fileWrittenAt === 'number' && Number.isFinite(fileWrittenAt)
    && fileWrittenAt > 0 && fileWrittenAt <= now + 60 * 1000;
  const at = stamped ? fileWrittenAt : null;
  return {
    reason: 'renewal-refused',
    at,
    detail: `Signed out${at == null ? '' : ` ${fmtWhen(at, now)}`}: this login's renewal was refused.`
      + ' Another program may be renewing it without saving the new key.',
  };
}

function credentialWrittenAt(credPath, statFile) {
  try {
    return statFile(credPath).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Login state for one account, for the Accounts page as well as the Health tab.
 *
 * The Accounts page offers "Sign in again" on every card, and without this the
 * link reads the same whether the login is good for a month or ran out yesterday. Saying
 * which gives the link a reason.
 *
 * Only Claude publishes a login expiry. Codex writes short-lived tokens and no stamp for
 * the login behind them, so it reports being signed in and nothing more. Inventing a date
 * from the token it does have would repeat the mistake this check was just fixed for.
 */
export function accountLoginState(account, now = Date.now(), readFile = fs.readFileSync, statFile = fs.statSync) {
  if (account?.login) {
    return account.login;
  }
  const def = PROVIDERS[account?.provider];
  if (!def) {
    if (account?.provider === 'antigravity') {
      return { signedIn: true, level: 'ok', detail: 'Signed in' };
    }
    return { signedIn: false, level: 'warn', detail: 'Unknown tool' };
  }
  const credPath = path.join(account.home, def.credFile);
  if (!fs.existsSync(credPath)) {
    return { signedIn: false, level: 'warn', detail: 'Not signed in' };
  }
  if (account.provider !== 'claude') return { signedIn: true, level: 'ok', detail: 'Signed in' };
  try {
    const oauth = JSON.parse(readFile(credPath, 'utf8'))?.claudeAiOauth ?? {};
    // Claude leaves a metadata tombstone behind when a refresh token is rejected:
    // empty credentials plus the old plan and refresh-expiry stamps. File existence and
    // that stale date are not proof of a usable login.
    const hasAccess = typeof oauth.accessToken === 'string' && oauth.accessToken.length > 0;
    const hasRefresh = typeof oauth.refreshToken === 'string' && oauth.refreshToken.length > 0;
    if (!hasAccess && !hasRefresh) {
      // The refusal sentence is carried, not spoken: this reader cannot tell a refused
      // renewal from a login that lives in the system store, and only a vendor probe can.
      // Whoever has one attaches it; everyone else keeps the plain, safe line.
      const refused = claudeRenewalRefusal(oauth, {
        fileWrittenAt: credentialWrittenAt(credPath, statFile),
        now,
      });
      return refused
        ? { signedIn: false, level: 'warn', detail: 'Not signed in', ifSignedOut: refused }
        : { signedIn: false, level: 'warn', detail: 'Not signed in' };
    }
    return { signedIn: true, ...claudeLoginState(oauth, now) };
  } catch {
    return { signedIn: null, level: 'info', detail: 'Sign-in status unavailable' };
  }
}

/**
 * Parse the deliberately small, non-secret result of `claude auth status --json`.
 * Raw command output never leaves this module.
 */
export function parseClaudeAuthStatus(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? '').trim());
    if (!parsed || typeof parsed.loggedIn !== 'boolean') return null;
    return {
      loggedIn: parsed.loggedIn,
      authMethod: typeof parsed.authMethod === 'string' ? parsed.authMethod : null,
      apiProvider: typeof parsed.apiProvider === 'string' ? parsed.apiProvider : null,
      email: typeof parsed.email === 'string' ? parsed.email : null,
      organizationUuid: typeof parsed.orgId === 'string' ? parsed.orgId : null,
      organizationName: typeof parsed.orgName === 'string' ? parsed.orgName : null,
      plan: typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : null,
    };
  } catch {
    return null;
  }
}

/**
 * The plan name a person sees in Claude's own settings. Claude Code still reports the old
 * subscription word ("max") after Anthropic renamed Max 20x to Ultra in October 2026, and
 * only the organization's rate-limit tier tells the two Max sizes apart, so the tier
 * decides the name. Anything unrecognized keeps the vendor's own word, capitalized.
 */
export function claudePlanName(subscriptionType, rateLimitTier) {
  if (typeof subscriptionType !== 'string' || !subscriptionType) return null;
  if (subscriptionType === 'max' && typeof rateLimitTier === 'string' && /max_20x/.test(rateLimitTier)) {
    return 'Ultra';
  }
  return subscriptionType[0].toUpperCase() + subscriptionType.slice(1);
}

/**
 * The organization's rate-limit tier from the account's own `.claude.json`. Not a secret,
 * and absent is fine: the plan name then falls back to Claude's subscription word.
 */
export function readClaudeRateLimitTier(home, readFile = fs.readFileSync) {
  try {
    const tier = JSON.parse(readFile(path.join(home, '.claude.json'), 'utf8'))?.oauthAccount?.organizationRateLimitTier;
    return typeof tier === 'string' && tier.length > 0 ? tier : null;
  } catch {
    return null;
  }
}

/**
 * Ask Claude itself whether this account home is signed in. This is authoritative
 * across credential-format changes and never reads or returns the credential itself.
 */
export async function verifiedAccountLoginState(account, {
  runImpl = runFile,
  executable = 'claude',
  now = Date.now(),
} = {}) {
  const fallback = accountLoginState(account, now);
  if (account?.provider !== 'claude') return fallback;

  const env = accountScopedEnv(account, process.env);

  let raw = null;
  try {
    const launch = claudeAuthStatusLaunch(executable);
    const result = await runImpl(launch.file, launch.args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 64 * 1024,
      ...launch.options,
      env,
    });
    raw = result?.stdout;
  } catch (error) {
    // Logged out is an expected exit-1 with valid JSON on stdout.
    raw = error?.stdout;
  }

  const status = parseClaudeAuthStatus(raw);
  if (!status) {
    // A failed/missing probe cannot disprove a secure-store login. Only valid vendor
    // JSON may establish a verified result in either direction.
    return { signedIn: null, level: 'info', detail: 'Sign-in status unavailable', verified: false };
  }
  if (!status.loggedIn) {
    // Claude has just confirmed this account is signed out, which rules out the system-store
    // reading of the same marks. Where the folder carries a reason, it can now be said.
    const refused = fallback.ifSignedOut;
    return refused
      ? { signedIn: false, level: 'warn', detail: refused.detail, reason: refused.reason, verified: true }
      : { signedIn: false, level: 'warn', detail: 'Not signed in', verified: true };
  }
  const isSubscription = status.authMethod === 'claude.ai'
    && (status.apiProvider == null || status.apiProvider === 'firstParty');
  if (!isSubscription) {
    const method = status.authMethod === 'api_key'
      ? 'API-key authentication'
      : status.authMethod ? `${status.authMethod} authentication` : 'non-subscription authentication';
    return {
      signedIn: false,
      level: 'warn',
      detail: `Claude is using ${method}, not this Claude subscription login`,
      verified: true,
      authMethod: status.authMethod,
      apiProvider: status.apiProvider,
    };
  }
  const localDetail = fallback.signedIn === true
    ? { level: fallback.level, detail: fallback.detail }
    : { level: 'ok', detail: 'Signed in' };
  return {
    signedIn: true,
    ...localDetail,
    verified: true,
    authMethod: status.authMethod,
    apiProvider: status.apiProvider,
    email: status.email,
    organizationUuid: status.organizationUuid,
    organizationName: status.organizationName,
    plan: claudePlanName(status.plan, readClaudeRateLimitTier(account.home)),
  };
}

function fmtDate(ms) {
  return new Date(ms).toLocaleDateString();
}

/**
 * "at 3:26 PM" for something that happened today, "on 17/09/2026" for anything older.
 * A sign-out is usually discovered the same day, where the clock time is what lets somebody
 * match it against whatever else was running; a date alone would not.
 */
function fmtWhen(ms, now) {
  const when = new Date(ms);
  const today = new Date(now);
  const sameDay = when.getFullYear() === today.getFullYear()
    && when.getMonth() === today.getMonth()
    && when.getDate() === today.getDate();
  return sameDay
    ? `at ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : `on ${when.toLocaleDateString()}`;
}

/** "in 3 days" / "in about 5 hours", so a sub-day figure never rounds up to "1 days". */
function inWords(ms) {
  const hours = Math.floor(ms / (60 * 60 * 1000));
  if (hours < 1) return 'within the hour';
  if (hours < 48) return `in about ${hours} hour${hours === 1 ? '' : 's'}`;
  return `in ${Math.floor(ms / DAY)} days`;
}

/**
 * Whether the Ollama check belongs in this run: when Ollama is installed, or when the
 * caller cannot say what is installed. The window and `switchboard doctor` both pass the
 * same installed list, so they show or leave out the check together.
 */
export function shouldCheckOllama(isInstalled) {
  return typeof isInstalled !== 'function' || isInstalled('ollama') === true;
}

/**
 * The health checks as the tray and the window run them, in the main process, without
 * holding it: the registry is read first in two processes that do not block
 * (readEnvironmentHives), so the many variables the checks look at, and the PATH lookups of
 * the installed tools, are answered from that reading instead of one waiting `reg` each.
 * `loginStateOf` gives one account's sign-in (the main process keeps a cache of them);
 * `extra` carries anything else runChecks takes (the T3 Code inputs). `detect` and
 * `readHives` exist for tests.
 */
export async function runChecksWithoutBlocking({ accounts = [], loginStateOf = accountLoginState, settings = null, extra = {}, detect = detectInstalled, readHives = readEnvironmentHives } = {}) {
  const env = await readHives();
  const loginStates = {};
  const [, tools] = await Promise.all([
    Promise.all(accounts.map(async (account) => { loginStates[account.id] = await loginStateOf(account); })),
    detect(),
  ]);
  const installedIds = new Set((tools ?? []).filter((t) => t.installed).map((t) => t.id));
  // return runChecks({ accounts, loginStates, settings, env: { user: env.user, machine: env.machine, process: readProcessEnv }, isInstalled: (id) => installedIds.has(id), ...extra });
  return runChecks({ accounts, loginStates, settings, env: { user: env.user, machine: env.machine, process: readProcessEnv }, isInstalled: (id) => installedIds.has(id), offPath: (tools ?? []).filter((t) => offPathNote(t)), ...extra });
}

/**
 * Health checks. Levels: ok, info, warn, bad. Checks report; fixes stay with the human
 * (removing an env var or a proxy entry is an explicit choice, not a side effect).
 *
 * Every check that can be a warning or a failure also carries `needs`: what needs the
 * person, in a few words of its own, which the status sentence reads out (core/attention.js).
 * A title describes the check and can name the part that is fine ("is signed in"); `needs`
 * always names the problem. `test/doctor-needs.test.js` makes every amber or red check here
 * and fails on one without it.
 */
export async function runChecks({
  accounts = [],
  loginStates = {},
  settings = null,
  env = { user: readUserEnv, machine: readMachineEnv, process: readProcessEnv },
  fetchImpl = fetch,
  isInstalled = null,
  t3LeaseSha = null,
  t3LocalFolders = null,
  t3Environments = null,
  offPath = [],
  now = Date.now(),
} = {}) {
  const checks = [];

  // 1. API keys silently outrank subscription logins in Claude Code's auth precedence.
  //    User-scope entries get a one-click fix; machine scope needs an admin terminal.
  const overrides = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']
    .map((n) => ({ name: n, scopes: scopesWith(n, env) }))
    .filter((h) => h.scopes.length > 0);
  if (overrides.length === 0) {
    // checks.push({ id: 'billing-override', level: 'ok', title: 'No API key overriding subscription billing', detail: 'ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN not set at machine or user scope' });
    checks.push({ id: 'billing-override', level: 'ok', title: 'No API key is set that would bill Claude Code per use', detail: 'ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN not set at machine or user scope' });
  } else {
    for (const h of overrides) {
      checks.push({
        id: `billing-override-${h.name}`,
        level: 'bad',
        title: `${h.name} would override subscription billing`,
        needs: `${h.name} would bill Claude Code per use`,
        detail: `Set at ${h.scopes.join(' and ')} scope. New Claude runs would bill the API, not the subscription.` + (h.scopes.includes('machine') ? ' Machine scope must be removed from an admin terminal.' : ''),
        fix: h.scopes.includes('user') ? { action: 'remove-user-env', args: { name: h.name }, label: 'Remove (user scope)', confirm: `Remove ${h.name} from your user environment? New processes will stop using it; running processes are unchanged.` } : undefined,
      });
    }
  }

  // Other persistent credential/routing inputs can bypass CLAUDE_CONFIG_DIR just as
  // completely as an API key. Keep API keys and the common OAuth pin in their more
  // specific checks below; name every remaining override here.
  const routeOverrides = CLAUDE_CREDENTIAL_ENV_VARS
    .filter((name) => !['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES'].includes(name))
    .map((name) => ({ name, scopes: scopesWith(name, env) }))
    .filter((hit) => hit.scopes.length > 0);
  for (const hit of routeOverrides) {
    checks.push({
      id: `routing-override-${hit.name}`,
      level: 'warn',
      title: `${hit.name} overrides per-account Claude routing`,
      needs: `${hit.name} overrides which account Claude Code uses`,
      detail: `Set at ${hit.scopes.join(' and ')} scope. New Claude Code terminals may ignore the account Switchboard set for new terminals.` + (hit.scopes.includes('machine') ? ' Machine scope must be removed from an admin terminal.' : ''),
      fix: hit.scopes.includes('user') ? { action: 'remove-user-env', args: { name: hit.name }, label: 'Remove (user scope)', confirm: `Remove ${hit.name} from your user environment? New Claude Code terminals will use the account Switchboard set; anything already open keeps its account.` } : undefined,
    });
  }

  // Keys for the other tools. Switchboard leaves them out of every account-scoped process
  // (see CREDENTIAL_ENV_VARS), so an account signs in one way only. A tool that was set up
  // through one of these alone now gets no sign-in from it, and its lanes fail as a refused
  // sign-in; this is where that is said, rather than discovered run by run. Only for tools
  // in use here (a registered account or a lane): GH_TOKEN or OPENAI_API_KEY set for other
  // work is none of Switchboard's business. No removal is offered either, because the
  // same variables serve `gh`, git and other programs this cannot see.
  const inUse = new Set([
    ...accounts.map((a) => a.provider),
    ...(settings?.lanes ?? []).map((l) => l.harness),
  ]);
  const otherKeys = new Map();
  for (const [provider, names] of Object.entries(CREDENTIAL_ENV_VARS)) {
    if (provider === 'claude' || !inUse.has(provider)) continue;
    for (const name of names) {
      if (!otherKeys.has(name)) otherKeys.set(name, []);
      otherKeys.get(name).push(PROVIDERS[provider]?.name ?? provider[0].toUpperCase() + provider.slice(1));
    }
  }
  for (const [name, tools] of otherKeys) {
    const scopes = scopesWith(name, env);
    if (!scopes.length) continue;
    checks.push({
      id: `ignored-key-${name}`,
      level: 'info',
      title: `${name} is set, and ${tools.join(' and ')} runs ignore it`,
      detail: `Set at ${scopes.join(' and ')} scope. Runs, sign-ins and account terminals for ${tools.join(', ')} start without it, so each account signs in only through its own sign-in. If one of these tools was set up through this variable alone, sign it in from Switchboard instead.`,
    });
  }

  // 2. A persistent OAuth token outranks the config-folder login, so switching folders
  //    would change nothing for CLI runs until the token is removed.
  const pinScopes = scopesWith('CLAUDE_CODE_OAUTH_TOKEN', env);
  if (pinScopes.length > 0) {
    checks.push({
      id: 'token-pin',
      level: 'warn',
      title: 'A persistent Claude token pins every run to one account',
      needs: 'A Claude token pins every run to one account',
      detail: `CLAUDE_CODE_OAUTH_TOKEN is set at ${pinScopes.join(' and ')} scope. It outranks each account's own sign-in, so switching accounts will not change what command-line runs bill until it is removed.` + (pinScopes.includes('machine') ? ' Machine scope must be removed from an admin terminal.' : ''),
      fix: pinScopes.includes('user') ? { action: 'remove-user-env', args: { name: 'CLAUDE_CODE_OAUTH_TOKEN' }, label: 'Remove (user scope)', confirm: 'Remove CLAUDE_CODE_OAUTH_TOKEN from your user environment? New processes will use each account folder\'s own login instead, which is what makes switching real. Running processes keep working; anything that needs a fixed token should carry its own.' } : undefined,
    });
  }

  // 3. Per-account credential state, from each account's own vendor folder.
  for (const a of accounts) {
    const def = PROVIDERS[a.provider];
    if (!def) continue;
    // A tool that is not installed has no sign-in to offer: its Sign in would open a terminal
    // that cannot find the tool (2026-12-19, Codex on a laptop where it was never installed).
    // Its accounts are reported once below, as not installed, with what to do about it.
    if (isInstalled && !isInstalled(a.provider)) continue;
    const login = Object.prototype.hasOwnProperty.call(loginStates, a.id)
      ? loginStates[a.id]
      : accountLoginState(a, now);
    // const state = login.signedIn === true ? 'is signed in' : login.signedIn === false ? 'is not signed in' : ': sign-in is unknown';
    // A login that has ended or ends soon is still signed in, but what needs the person is a
    // new sign-in, so its title says that, in the words its account card uses; "is signed
    // in" read out as the reason something needs you would say the opposite.
    const renew = login.signedIn === true && login.level === 'warn';
    const state = renew ? 'needs a new sign-in' : login.signedIn === true ? 'is signed in' : login.signedIn === false ? 'is not signed in' : ': sign-in is unknown';
    const hint = login.signedIn === false ? ` Sign in with: ${def.loginHint}` : '';
    // The window puts the button that fixes a sign-in on the same line, so its words carry no
    // command; the command stays in what `switchboard doctor` prints (`detail`). A sign-in
    // that has ended or ends soon still reads as signed in, and asks to be signed in again.
    const needsSignIn = login.signedIn === false || renew;
    checks.push({
      id: `cred-${a.id}`,
      level: login.level,
      title: `${def.name} ${a.label} ${state}`.replace(' :', ':'),
      needs: needsSignIn ? `${def.name} ${a.label} ${renew ? 'needs a new sign-in' : 'is not signed in'}` : `${def.name} ${a.label}: ${login.detail}`.replace(/\.$/, ''),
      detail: `${login.detail}.${hint}`.replace('..', '.'),
      windowDetail: `${login.detail}.`.replace('..', '.'),
      fix: needsSignIn ? { action: 'signin', args: { id: a.id }, label: login.signedIn === false ? 'Sign in' : 'Sign in again' } : undefined,
      // Whose sign-in needs the person, so the status answer counts that account once
      // (core/attention.js onceByAccount): its switching list row shows this sign-in too.
      signInOf: needsSignIn ? a.id : undefined,
    });
  }

  // 4. A Codex config that routes through a custom endpoint fails opaquely when that
  //    endpoint is down. Flag any non-default base_url so the failure has a name.
  for (const a of accounts.filter((x) => x.provider === 'codex')) {
    try {
      const toml = fs.readFileSync(path.join(a.home, 'config.toml'), 'utf8');
      for (const m of toml.matchAll(/^\s*base_url\s*=\s*"([^"]+)"/gm)) {
        const url = m[1];
        if (!/openai\.com|chatgpt\.com/i.test(url)) {
          checks.push({
            id: `codex-baseurl-${a.id}`,
            level: 'warn',
            title: `Codex "${a.label}" routes through a custom endpoint`,
            needs: `Codex "${a.label}" routes through a custom endpoint`,
            detail: `config.toml sets base_url = ${url}. Runs fail if it is not listening; remove the entry to go direct.`,
            fix: { action: 'codex-remove-baseurl', args: { home: a.home }, label: 'Remove entry', confirm: `Comment out the custom base_url line in ${a.label}'s config.toml? A timestamped backup of the file is written first.` },
          });
        }
      }
    } catch { /* no config.toml is fine */ }
  }

  // The button every lane-token finding below carries: it opens the same `lane-token`
  // command in a window (src/main.js), so nobody has to copy a lane id into a terminal.
  // These lines are shown by the window and printed by `switchboard doctor`, so they use
  // the window's words (an approval, the switching list) and name the command in brackets.
  // The window shows `windowDetail` instead, the same words without the command, because its
  // Approve button sits on the same line and terminal commands belong in the terminal.
  // A row that was never approved says Approve; every other row says Approve again.
  // The Switching list puts the same button on each row, so it lives in core/lane-tokens.js.
  // const mintFix = (laneId, label, again = true) => ({
  //   action: 'mint-lane-token',
  //   args: { laneId, label },
  //   label: again ? 'Approve again' : 'Approve',
  //   confirm: `Approve ${label} for lending? A window opens and your browser asks you to approve. Then copy the setup token the window prints and paste it back into that window.`,
  // });
  const mintFix = approvalFix;

  // 5. A lane token the vendor stopped honouring. Nothing is down for terminals on this
  //    machine: they use the folder sign-in. The lease broker and automation are: a
  //    caller inside WSL or on another machine gets no token from the lane and cannot
  //    run on it at all (it never had a folder to fall back to). The only fix is minting
  //    a fresh token, and saying so here turns "mystery stalled fleet" into one command.
  for (const [laneId, entry] of Object.entries(settings?.laneTokens ?? {})) {
    if (!entry?.dead) continue;
    const account = accounts.find((a) => a.id === entry.accountId);
    const label = account?.label ?? entry.accountId ?? laneId;
    checks.push({
      id: `lane-token-${laneId}`,
      level: 'warn',
      title: `The approval (setup token) for ${label} was cancelled or has expired`,
      needs: `${label} needs approving again for lending`,
      detail: `Terminals on this computer still use the account's own sign-in, but it can no longer be lent, so WSL, T3 Code or another computer cannot use it, and switchboard run gets no setup token from it. Approve it again (switchboard lane-token ${laneId}).`,
      windowDetail: "Terminals on this computer still use the account's own sign-in, but it can no longer be lent, so WSL, T3 Code or another computer cannot use it, and switchboard run gets no setup token from it.",
      fix: mintFix(laneId, label),
    });
  }

  // 5b. A stored lane token this machine cannot decrypt. Its key is derived from the user
  //     name, computer name and home folder, so a renamed machine or a settings file
  //     copied from elsewhere lands here. Nothing is down; automation just gets no token.
  for (const [laneId, entry] of Object.entries(settings?.laneTokens ?? {})) {
    if (!entry?.unreadable) continue;
    const account = accounts.find((a) => a.id === entry.accountId);
    const label = account?.label ?? entry.accountId ?? laneId;
    checks.push({
      id: `lane-token-unreadable-${laneId}`,
      level: 'warn',
      title: `The approval (setup token) for ${label} cannot be read on this computer`,
      needs: `${label}'s approval cannot be read on this computer`,
      detail: `It was saved under a different user name, computer name or home folder, so this account cannot be lent and switchboard run gets no setup token from it; terminals on this computer still use its own sign-in. Approve it again (switchboard lane-token ${laneId}).`,
      windowDetail: 'It was saved under a different user name, computer name or home folder, so this account cannot be lent and switchboard run gets no setup token from it; terminals on this computer still use its own sign-in.',
      fix: mintFix(laneId, label),
    });
  }

  // 5c. A Claude lane with no token at all. Terminals on this machine never notice: they
  //     use the folder sign-in. The lease broker and automation do: a caller inside WSL or
  //     on another machine can only be lent a lane that holds a setup token, so a lane
  //     without one is invisible to them. Dead and unreadable tokens have their own lines
  //     above; this one is for a lane that was never minted for.
  for (const lane of (settings?.lanes ?? []).filter((l) => l?.harness === 'claude')) {
    if (laneTokenState(settings, lane.id) !== 'none') continue;
    const account = accounts.find((a) => a.id === lane.accountId);
    const label = account?.label ?? lane.accountId ?? lane.id;
    checks.push({
      id: `lane-token-missing-${lane.id}`,
      // Amber only while lending is on: putting accounts on the switching list for
      // switching alone must not raise an alarm about lending, which nobody asked for.
      // The row stays, so the approval is still offered (switchboard run uses it too).
      level: settings?.gateway?.enabled === true ? 'warn' : 'info',
      title: `Lending for ${label} needs approval`,
      needs: `Lending for ${label} needs approval`,
      detail: `Other places can borrow a Claude Code account, and switchboard run can use it, only once it is approved; terminals on this computer are not affected. Approve it (switchboard lane-token ${lane.id}, or for every row that lacks one: switchboard lane-token --missing).`,
      windowDetail: 'Other places can borrow a Claude Code account, and switchboard run can use it, only once it is approved; terminals on this computer are not affected.',
      fix: mintFix(lane.id, label, false),
    });
  }

  // 6. A live lane token minted under a different login than the lane's folder now
  //    carries. Re-signing the folder does not touch the stored token, so dry-run and
  //    the lease broker stop handing it out rather than billing the old account, and
  //    automation gets no token from the lane. Saying so here is what turns "the fleet
  //    stopped using its token" into a one-command repair.
  for (const [laneId, entry] of Object.entries(settings?.laneTokens ?? {})) {
    if (!entry || entry.dead || entry.unreadable) continue;
    const account = accounts.find((a) => a.id === entry.accountId);
    // An unregistered account already makes the lane unselectable, and leaves no
    // folder to read an identity from, so the mismatch check has nothing to add.
    if (!account) continue;
    if (laneTokenIdentityMatches(entry, readClaudeAccountIdentity(account.home))) continue;
    checks.push({
      id: `lane-token-identity-${laneId}`,
      level: 'warn',
      title: `The approval (setup token) for ${account.label} no longer matches the folder sign-in`,
      needs: `${account.label}'s approval no longer matches its sign-in`,
      detail: `The account's folder is signed in as a different account than the one that was approved (or its sign-in cannot be read, or the approval does not say who gave it), so it is not lent and switchboard run does not use the setup token, rather than billing the wrong account; terminals on this computer still use the folder sign-in. Sign the folder back in, or approve it again (switchboard lane-token ${laneId}).`,
      windowDetail: "The account's folder is signed in as a different account than the one that was approved (or its sign-in cannot be read, or the approval does not say who gave it), so it is not lent and switchboard run does not use the setup token, rather than billing the wrong account; terminals on this computer still use the folder sign-in. Sign the folder back in, or approve it again.",
      fix: mintFix(laneId, account.label),
    });
  }

  // 6b. T3 Code environments pointed at the broker (`switchboard t3 setup`): one whose last
  //     setup or proof run failed cannot borrow, and one whose wrapper is older than this
  //     Switchboard, or that lacks an account added since, is missing something. Each says
  //     the command that puts it right; nothing here reaches out to the machine itself.
  //     `t3LocalFolders` is what the caller found in this machine's own wrapper folders: a real
  //     Claude in one is started by T3 in the wrapper's place, and only the folder shows it.
  //     `t3Environments`, when given, is the very list Other places draws (currentT3Status in
  //     core/t3env-run.js, judged with the Codex accounts, Antigravity and lending's port and
  //     address too), so an environment that page shows as out of date is counted here.
  const lendableIds = lendableClaudeAccounts({ accounts }, settings ?? {}).lendable.map((a) => a.id);
  // for (const env of t3EnvironmentStatus(settings ?? {}, { leaseSha: t3LeaseSha, localFolders: t3LocalFolders, lendableIds, now })) {
  const environments = Array.isArray(t3Environments) ? t3Environments : t3EnvironmentStatus(settings ?? {}, { leaseSha: t3LeaseSha, localFolders: t3LocalFolders, lendableIds, now });
  for (const env of environments) {
    if (env.state === 'ok') {
      // The start-up refresh moves a real Claude out of this machine's wrapper folders with
      // nobody watching, and T3 then cannot start those entries until it is restarted. Setting
      // up again would change nothing, so this line carries the restart advice alone, for as
      // long as the status line does. It is information, not a warning: Switchboard cannot
      // tell whether T3 has been restarted since.
      if (env.restartT3) {
        checks.push({
          id: `t3-env-${env.id}`,
          level: 'info',
          title: `T3 Code may need a restart before its Switchboard entries start (${env.id})`,
          detail: `${env.detail}.`,
        });
      }
      continue;
    }
    checks.push({
      id: `t3-env-${env.id}`,
      level: 'warn',
      title: env.state === 'failed'
        ? `T3 Code environment ${env.id} cannot borrow accounts from Switchboard`
        : `T3 Code environment ${env.id} is out of date`,
      needs: env.state === 'failed'
        ? `T3 Code environment ${env.id} cannot borrow accounts`
        : `T3 Code environment ${env.id} is out of date`,
      detail: `${env.detail}. Run: switchboard t3 setup ${env.id} (or the Set up again button on Other places).`,
      windowDetail: `${env.detail}. Use Set up again on Other places.`,
    });
  }

  // 6c. A tool found in a known install folder but not on PATH. Open terminal and Sign in
  //     start it by name and fail, so the person has a step to take; its card on
  //     Command-line tools marks it "not on PATH" in amber and says the same words.
  for (const t of Array.isArray(offPath) ? offPath : []) {
    const note = offPathNote(t);
    if (!note) continue;
    checks.push({
      id: `off-path-${t.id}`,
      level: 'warn',
      title: `${t.name} is installed but not on PATH`,
      needs: `${t.name} is not on PATH`,
      detail: note,
      windowDetail: note,
    });
  }

  // 7. Registrations left behind by a tool that is no longer here. Switchboard registers
  //    a vendor folder it finds at startup, so installing a tool created an account and
  //    uninstalling left it, holding open a section and a tray row for something with
  //    nothing to run it. Reported rather than removed on sight: a tool can fall off PATH
  //    for a shell's lifetime, and dropping someone's registrations over that would be
  //    worse than leaving them. The folder and its login are never touched either way.
  if (isInstalled) {
    for (const account of accounts.filter((a) => !isInstalled(a.provider))) {
      const name = PROVIDERS[account.provider]?.name ?? account.provider;
      checks.push({
        id: `stray-account-${account.id}`,
        level: 'info',
        title: `${name} is not installed, but "${account.label}" is still on Switchboard's list`,
        detail: `Nothing is broken; the account simply has no tool to run it, so it is hidden from the Accounts page and the tray menu. Install ${name} again and it comes straight back. Removing it takes it off Switchboard's list only: the folder ${account.home} and its sign-in stay.`,
        fix: { action: 'unregister-account', args: { id: account.id }, label: 'Remove', confirm: `Remove "${account.label}" from Switchboard's list? Its folder and sign-in stay on this computer, and installing ${name} again adds it back.` },
      });
    }
  }

  // 8. Local runtime reachability, informational only, and only for someone who has
  //    Ollama. It was asked on every computer, so a person who never installed Ollama
  //    was told to start it. Without a way to tell what is installed the check still
  //    runs, because saying nothing would hide it from the one person who needs it.
  if (shouldCheckOllama(isInstalled)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      const resp = await fetchImpl('http://127.0.0.1:11434/api/version', { signal: controller.signal }).finally(() => clearTimeout(timer));
      if (resp.ok) checks.push({ id: 'ollama', level: 'ok', title: 'Ollama service is running', detail: 'Local models are available' });
    } catch {
      checks.push({ id: 'ollama', level: 'info', title: 'Ollama service not running', detail: 'Start it to use local models' });
    }
  }

  return checks;
}
