; Noir NSIS hooks (bundle.windows.nsis.installerHooks).
;
; The installer is per-user (no admin). Website blocking needs one privileged piece, so after install we run
; the bundled helper ONCE elevated (a single UAC prompt): `noir-blocker.exe install` copies itself into
; Program Files and registers the on-demand "Noir Blocker" scheduled task. If the user declines, Noir still
; works (apps still block) and Settings -> Blocklist offers the same install later.

!macro NSIS_HOOK_POSTINSTALL
  ; Skip if the task already exists (updates and reinstalls must not prompt again).
  nsExec::Exec '"$SYSDIR\schtasks.exe" /Query /TN "Noir Blocker"'
  Pop $0
  ${If} $0 != 0
  ${AndIf} ${FileExists} "$INSTDIR\noir-blocker.exe"
    ExecShellWait "runas" "$INSTDIR\noir-blocker.exe" "install" SW_HIDE
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Updates run the old uninstaller with /UPDATE: keep the helper registered then.
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$SYSDIR\schtasks.exe" /Query /TN "Noir Blocker"'
    Pop $0
    ${If} $0 == 0
    ${AndIf} ${FileExists} "$INSTDIR\noir-blocker.exe"
      ; Clears Noir's hosts-file block, deletes the task and the Program Files copy (one UAC prompt).
      ExecShellWait "runas" "$INSTDIR\noir-blocker.exe" "uninstall" SW_HIDE
    ${EndIf}
  ${EndIf}
!macroend
