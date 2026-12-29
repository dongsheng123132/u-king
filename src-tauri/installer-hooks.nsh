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

; Run the same preflight as the portable app, before replacing any files.
; Use a distinct name so the current-user process guard never sees the helper.
!macro NSIS_HOOK_PREINSTALL
  InitPluginsDir
  File "/oname=$PLUGINSDIR\uking-runtime-check.exe" "${MAINBINARYSRCPATH}"
  DetailPrint "正在检查 WebView2。缺少组件时将安装微软独立运行库，请稍候…"
  ClearErrors
  StrCpy $R8 1
  ${If} ${Silent}
    ExecWait '"$PLUGINSDIR\uking-runtime-check.exe" --webview2-install "$EXEDIR" --yes' $R8
  ${Else}
    ExecWait '"$PLUGINSDIR\uking-runtime-check.exe" --webview2-install "$EXEDIR"' $R8
  ${EndIf}
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "无法启动 WebView2 检查。请重新下载安装包。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $R8 != 0
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend
