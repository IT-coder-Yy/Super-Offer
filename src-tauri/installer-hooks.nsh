; 一键更新先启动安装器再退出旧程序。只检查现有文件的写入权限，不创建或修改它。
!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    ${For} $0 1 50
      ; GENERIC_WRITE，允许其他进程读写和删除，OPEN_EXISTING。
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r1'
      ${If} $1 P<> -1
        System::Call 'kernel32::CloseHandle(p r1)'
        ${Break}
      ${EndIf}
      Sleep 200
    ${Next}
    ${If} $1 P= -1
      nsis_tauri_utils::StrReplace "$(appRunning)" "{{product_name}}" "${PRODUCTNAME}"
      Pop $0
      Abort $0
    ${EndIf}
  ${EndIf}
!macroend
