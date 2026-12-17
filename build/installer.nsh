!include "WordFunc.nsh"

!macro customInstall
  ; The installer starts Switchboard after it finishes, the same way a shortcut does, so the
  ; app cannot tell that start from a person's. This file says the next start is the
  ; installer's, which keeps an update or a re-install from opening the window on a computer
  ; that is already set up (core/startup.js reads it, then removes it). An install that does
  ; not start the app leaves it behind, and the app ignores a file more than ten minutes old.
  ClearErrors
  FileOpen $1 "$INSTDIR\started-by-setup" w
  ${IfNot} ${Errors}
    FileWrite $1 "1"
    FileClose $1
  ${EndIf}

  DetailPrint "Adding Switchboard CLI to PATH"
  ReadRegStr $0 HKCU "Environment" "PATH"
  ${If} $0 != ""
    ${WordFind} "$0" "$INSTDIR\bin" "E+1{" $R0
    ${If} $R0 != ""
      WriteRegExpandStr HKCU "Environment" "PATH" "$0;$INSTDIR\bin"
      SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
    ${EndIf}
  ${Else}
    WriteRegExpandStr HKCU "Environment" "PATH" "$INSTDIR\bin"
    SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${EndIf}
!macroend

!macro customUnInstall
  DetailPrint "Removing Switchboard CLI from PATH"
  ReadRegStr $0 HKCU "Environment" "PATH"
  ${WordReplace} "$0" ";$INSTDIR\bin" "" "+" $R0
  ${WordReplace} "$R0" "$INSTDIR\bin;" "" "+" $R1
  ${WordReplace} "$R1" "$INSTDIR\bin" "" "+" $R2
  WriteRegExpandStr HKCU "Environment" "PATH" "$R2"
  SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend
