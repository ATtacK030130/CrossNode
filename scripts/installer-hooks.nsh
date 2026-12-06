; Installed stable data belongs to the current Windows user, never $INSTDIR.
; An interrupted installation leaves this marker for Crossnode's recovery gate.
!macro NSIS_HOOK_PREINSTALL
  Push $0
  ClearErrors
  CreateDirectory "$LOCALAPPDATA\CrossnodeWorkstation\installed\stable.control"
  FileOpen $0 "$LOCALAPPDATA\CrossnodeWorkstation\installed\stable.control\.installing" w
  IfErrors crossnode_marker_failed
  FileWrite $0 "Crossnode installation in progress$\r$\n"
  FileClose $0
  IfErrors crossnode_marker_failed
  Pop $0
  Goto crossnode_marker_ready
  crossnode_marker_failed:
    Pop $0
    MessageBox MB_OK|MB_ICONSTOP "Crossnode could not mark this installation. No application files will be replaced."
    Abort
  crossnode_marker_ready:
  ; Only a separately built disposable-runner acceptance fixture defines this.
  ; Normal release installers never pause here.
  !ifdef CROSSNODE_ACCEPTANCE_PAUSE_PREINSTALL
    Sleep 30000
  !endif
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Error flags can be cleared by other installer operations. Verify the installed
  ; runtime itself, including its release version, before clearing the marker.
  Push $0
  Push $1
  ; VERSION is the fixed version in Tauri's generated installer, not manifest data.
  nsExec::ExecToStack '"$INSTDIR\runtime\node.exe" "$INSTDIR\runtime\scripts\verify-installed-runtime.mjs" "${VERSION}"'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 crossnode_install_verify_failed
  Pop $1
  Pop $0
  ClearErrors
  Delete "$LOCALAPPDATA\CrossnodeWorkstation\installed\stable.control\.installing"
  IfErrors crossnode_install_incomplete
  Goto crossnode_install_complete
  crossnode_install_verify_failed:
    Pop $1
    Pop $0
  crossnode_install_incomplete:
    MessageBox MB_OK|MB_ICONSTOP "Crossnode installation is incomplete. Run this installer again to repair it. Your conversations were not removed."
    Abort
  crossnode_install_complete:
!macroend
