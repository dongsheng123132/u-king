; Tauri's default check kills a matching process during silent and passive
; installs. Give the app time to exit on its own, then refuse the operation.
; Never terminate a user's PTYs to replace an executable.
!macro UKingWaitForExit image
  Push $R0
  Push $R1
  StrCpy $R1 20
  ${Do}
    nsis_tauri_utils::FindProcessCurrentUser "${image}"
    Pop $R0
    ${If} $R0 == "1"
      ${ExitDo}
    ${EndIf}
    ${If} $R1 == 0
      SetErrorLevel 32
      IfSilent +2
      MessageBox MB_OK|MB_ICONEXCLAMATION "U-King 正在运行。请先保存工作并从托盘退出，再重试。$\r$\nSave your work and exit U-King from the tray before retrying." /SD IDOK
      Quit
    ${EndIf}
    Sleep 250
    IntOp $R1 $R1 - 1
  ${Loop}
  Pop $R1
  Pop $R0
!macroend

; Replace the final check in both the install and uninstall sections. A
; preinstall hook alone leaves a race with the subsequent forced shutdown.
!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executableName productName
  !insertmacro UKingWaitForExit "${executableName}"
!macroend

; .onInit runs before the maintenance page can launch an older uninstaller.
; Preserve Tauri's current-user context and stop compilation on mode changes.
!macroundef SetContext
!macro SetContext
  !if "${INSTALLMODE}" != "currentUser"
    !error "Review the process guard before changing installation scope"
  !endif
  SetShellVarContext current
  ${If} ${RunningX64}
    !if "${ARCH}" == "x64"
      SetRegView 64
    !else if "${ARCH}" == "arm64"
      SetRegView 64
    !else
      SetRegView 32
    !endif
  ${EndIf}
  !insertmacro UKingWaitForExit "${MAINBINARYNAME}.exe"
!macroend
