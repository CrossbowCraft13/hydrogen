; The power button's alarm is a task in Windows. It goes with the app, but not when a new version takes over.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec 'schtasks /Delete /TN "Hydrogen wake up" /F'
    Pop $0
  ${endIf}
!macroend
