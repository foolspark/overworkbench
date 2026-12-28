; electron-builder 的 NSIS 自訂（package.json build.nsis.include）。存成 UTF-8 含 BOM。
; 已裝同一版時先問「修復／移除」，跟一般 App 的安裝程式一樣；裝的是不同版本（升級、降級）就直接往下走。
; 修復＝照常重裝（electron-builder 會先解除安裝舊的再裝），移除＝執行登錄的解除安裝程式後結束。

!include nsDialogs.nsh

!macro customWelcomePage
  Var MaintRepair
  Var MaintRemove

  Page custom MaintPageCreate MaintPageLeave

  Function MaintPageCreate
    ReadRegStr $0 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    StrCmp $0 "${VERSION}" +2
      Abort

    !insertmacro MUI_HEADER_TEXT "${PRODUCT_NAME} ${VERSION} 已經安裝" "請選擇要執行的動作。"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateRadioButton} 0 10u 100% 12u "修復：重新安裝 ${PRODUCT_NAME}，設定與對話資料都會保留"
    Pop $MaintRepair
    ${NSD_CreateRadioButton} 0 34u 100% 12u "移除：解除安裝 ${PRODUCT_NAME}（設定與對話資料不會刪除）"
    Pop $MaintRemove
    ${NSD_Check} $MaintRepair
    nsDialogs::Show
  FunctionEnd

  Function MaintPageLeave
    ${NSD_GetState} $MaintRemove $0
    ${If} $0 == ${BST_CHECKED}
      ReadRegStr $1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ${If} $1 != ""
        HideWindow
        ExecWait $1
      ${EndIf}
      Quit
    ${EndIf}
  FunctionEnd
!macroend
