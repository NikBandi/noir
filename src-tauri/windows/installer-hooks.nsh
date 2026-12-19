; Noir NSIS hooks (bundle.windows.nsis.installerHooks).
;
; The installer is per-user (no admin). Website blocking needs one privileged piece: `noir-blocker.exe install`
; (one UAC prompt) copies the helper into Program Files and registers the "Noir Blocker" scheduled task.
; If the user declines, Noir still works (apps still block) and Settings -> Blocklist offers the same install.
;
; `noir-blocker.exe check` (unelevated) prints the user's SID and exits 0 = installed copy is identical and the
; task exists, 2 = install/update needed, 3 = standard (non-admin) account: never prompt.
; A declined prompt is remembered in HKCU\Software\Noir\BlockerHelperDeclined so passive/auto updates
; (/P, /UPDATE) don't show UAC every time; interactive installs still offer it.

!macro NSIS_HOOK_POSTINSTALL
  ${If} ${FileExists} "$INSTDIR\noir-blocker.exe"
    nsExec::ExecToStack '"$INSTDIR\noir-blocker.exe" check'
    Pop $0 ; exit code
    Pop $1 ; SID
    ${If} $0 == 2
      ReadRegDWORD $2 HKCU "Software\Noir" "BlockerHelperDeclined"
      ${If} $2 == 1
      ${AndIf} $UpdateMode == 1
        ; previously declined: stay quiet during automatic updates
      ${ElseIf} $2 == 1
      ${AndIf} $PassiveMode == 1
        ; same for passive installs
      ${Else}
        ExecShellWait "runas" "$INSTDIR\noir-blocker.exe" 'install $1' SW_HIDE
        nsExec::ExecToStack '"$INSTDIR\noir-blocker.exe" check'
        Pop $0
        Pop $1
        ${If} $0 == 0
          DeleteRegValue HKCU "Software\Noir" "BlockerHelperDeclined"
        ${Else}
          WriteRegDWORD HKCU "Software\Noir" "BlockerHelperDeclined" 1
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Updates run the old uninstaller with /UPDATE: keep the helper registered then.
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$SYSDIR\schtasks.exe" /Query /TN "Noir Blocker"'
    Pop $0
    ${If} $0 == 0
      ; Elevate the admin-only Program Files copy, not the user-writable $INSTDIR one.
      ${If} ${FileExists} "$PROGRAMFILES64\Noir Blocker\noir-blocker.exe"
        ExecShellWait "runas" "$PROGRAMFILES64\Noir Blocker\noir-blocker.exe" "uninstall" SW_HIDE
      ${ElseIf} ${FileExists} "$INSTDIR\noir-blocker.exe"
        ExecShellWait "runas" "$INSTDIR\noir-blocker.exe" "uninstall" SW_HIDE
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
