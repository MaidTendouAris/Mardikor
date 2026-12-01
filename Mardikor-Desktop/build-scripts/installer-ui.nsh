!include "TextFunc.nsh"

!include "MUI2.nsh"

; Windows scales the dialogs and rasterizes their text for the current monitor.
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2,system
WindowIcon off
SetFont /LANG=2052 "Microsoft YaHei UI" 9
SetFont /LANG=1033 "Segoe UI" 9
!define MUI_TEXTCOLOR "172D4B"
!define MUI_INSTFILESPAGE_PROGRESSBAR smooth

; Modern UI's standard header contains an icon even without a header bitmap.
!ifdef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.InitWizard
  Function un.InitWizard
    ShowWindow $mui.Header.Image ${SW_HIDE}
    SetAutoClose true
  FunctionEnd
!else
  !define MUI_CUSTOMFUNCTION_GUIINIT InitWizard
  Function InitWizard
    ShowWindow $mui.Header.Image ${SW_HIDE}
    SetAutoClose true
  FunctionEnd
!endif

!macro customHeader
  !ifdef BUILD_UNINSTALLER
    ShowUninstDetails hide
  !else
    ShowInstDetails hide
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
  LangString SetupTitle 2052 "安装 Mardikor"
  LangString SetupTitle 1033 "Install Mardikor"
  LangString SetupIntro 2052 "在本机编写 Markdown，用 MDK 管理文稿、插图和附件。$\r$\n$\r$\n安装内容包括桌面编辑器和 mardikor 命令行工具。$\r$\n$\r$\n继续安装即表示接受 MIT 许可证。"
  LangString SetupIntro 1033 "Write Markdown locally and organize documents, images and attachments in MDK projects.$\r$\n$\r$\nIncludes the desktop editor and the mardikor command-line tool.$\r$\n$\r$\nBy continuing, you accept the MIT License."
  LangString SetupReadLicense 2052 "阅读 MIT 许可证"
  LangString SetupReadLicense 1033 "Read the MIT License"
  LangString SetupOverview 2052 "返回安装简介"
  LangString SetupOverview 1033 "Back to overview"
  LangString SetupDirectory 2052 "桌面编辑器和命令行工具将安装到下方文件夹。可通过“浏览”选择其他位置。"
  LangString SetupDirectory 1033 "The desktop editor and command-line tools will be installed in this folder. Choose Browse to select another location."
  LangString SetupReview 2052 "确认安装设置"
  LangString SetupReview 1033 "Review installation"
  LangString SetupReviewHint 2052 "检查安装位置，并选择要用 Mardikor 打开的文件。"
  LangString SetupReviewHint 1033 "Check the destination and choose which files to open with Mardikor."
  LangString SetupUserPath 2052 "安装位置 · 当前用户"
  LangString SetupUserPath 1033 "Install location · Current user"
  LangString SetupMachinePath 2052 "安装位置 · 所有用户"
  LangString SetupMachinePath 1033 "Install location · All users"
  LangString SetupFiles 2052 "文件关联"
  LangString SetupFiles 1033 "File associations"
  LangString SetupProjectFiles 2052 "自动注册 .mdk 工程和 .mdke 分发包的打开方式。"
  LangString SetupProjectFiles 1033 "Mardikor registers as a handler for .mdk projects and .mdke packages."
  LangString SetupMarkdown 2052 "同时使用 Mardikor 打开 Markdown 文件 (.md)"
  LangString SetupMarkdown 1033 "Also open Markdown files (.md) with Mardikor"
  LangString SetupFinishTitle 2052 "Mardikor 已安装"
  LangString SetupFinishTitle 1033 "Mardikor is installed"
  LangString SetupFinishText 2052 "现在可以打开文稿或新建 MDK 工程。要使用命令行工具，请打开新的终端，运行 mardikor --help。"
  LangString SetupFinishText 1033 "Open a document or create an MDK project. To use the command-line tools, open a new terminal and run mardikor --help."
  LangString SetupPathWarning 2052 "无法注册 mardikor 命令。可在安装目录的 bin 文件夹直接运行 mardikor.exe。"
  LangString SetupPathWarning 1033 "Could not add mardikor to PATH. You can run mardikor.exe from the bin folder in the install directory."

  !define MUI_DIRECTORYPAGE_TEXT_TOP "$(SetupDirectory)"

  Var IntroText
  Var LicenseView
  Var LicenseButton

  !macro customWelcomePage
    !insertmacro MUI_PAGE_INIT
    Page custom WelcomeShow

    Function WelcomeShow
      ${If} ${isUpdated}
      ${OrIf} ${UAC_IsInnerInstance}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "$(SetupTitle)" ""
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Quit
      ${EndIf}
      ${NSD_CreateLabel} 0 4u 100% 88u "$(SetupIntro)"
      Pop $IntroText
      ; Load the shipped license line by line (the full text exceeds an NSIS string).
      File "/oname=$PLUGINSDIR\mardikor-license.txt" "${PROJECT_DIR}\LICENSE"
      nsDialogs::CreateControl EDIT "${DEFAULT_STYLES}|${WS_TABSTOP}|${ES_MULTILINE}|${WS_VSCROLL}|${ES_AUTOVSCROLL}" ${WS_EX_CLIENTEDGE} 0 0 100% 102u ""
      Pop $LicenseView
      FileOpen $0 "$PLUGINSDIR\mardikor-license.txt" r
      ${Do}
        ClearErrors
        FileRead $0 $1
        ${IfThen} ${Errors} ${|} ${ExitDo} ${|}
        ${TrimNewLines} $1 $1
        SendMessage $LicenseView ${EM_REPLACESEL} 0 "STR:$1$\r$\n"
      ${Loop}
      FileClose $0
      ${NSD_Edit_SetReadOnly} $LicenseView 1
      SendMessage $LicenseView ${EM_SETSEL} 0 0
      SendMessage $LicenseView ${EM_SCROLLCARET} 0 0
      ShowWindow $LicenseView ${SW_HIDE}
      ${NSD_CreateButton} 0 111u 104u 18u "$(SetupReadLicense)"
      Pop $LicenseButton
      ${NSD_OnClick} $LicenseButton ToggleLicense
      ${NSD_SetText} $mui.Button.Next "$(^AgreeBtn)"
      nsDialogs::Show
    FunctionEnd

    Function ToggleLicense
      Pop $0
      System::Call 'user32::IsWindowVisible(p $LicenseView)i.r0'
      ${If} $0 == 0
        ShowWindow $IntroText ${SW_HIDE}
        ShowWindow $LicenseView ${SW_SHOW}
        ${NSD_SetText} $LicenseButton "$(SetupOverview)"
        ${NSD_SetFocus} $LicenseView
      ${Else}
        ShowWindow $LicenseView ${SW_HIDE}
        ShowWindow $IntroText ${SW_SHOW}
        ${NSD_SetText} $LicenseButton "$(SetupReadLicense)"
        ${NSD_SetFocus} $LicenseButton
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customPageAfterChangeDir
    Page custom ReviewPage

    Function ReviewPage
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      ${If} $MarkdownAssociationScope != $installMode
        !insertmacro ReadMarkdownAssociation
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "$(SetupReview)" "$(SetupReviewHint)"
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}

      ${If} $installMode == "all"
        StrCpy $1 "$(SetupMachinePath)"
      ${Else}
        StrCpy $1 "$(SetupUserPath)"
      ${EndIf}
      ${NSD_CreateLabel} 0 3u 100% 15u "$1"
      Pop $0
      SendMessage $0 ${WM_SETFONT} $mui.Header.Text.Font 0
      ; Preview the same normalized path the builder will use at install time.
      Push $INSTDIR
      !ifdef allowToChangeInstallationDirectory
        Call instFilesPre
      !endif
      ${NSD_CreateText} 0 21u 100% 16u "$INSTDIR"
      Pop $0
      Pop $INSTDIR
      ${NSD_Edit_SetReadOnly} $0 1

      ${NSD_CreateLabel} 0 56u 100% 15u "$(SetupFiles)"
      Pop $0
      SendMessage $0 ${WM_SETFONT} $mui.Header.Text.Font 0
      ${NSD_CreateLabel} 0 75u 100% 22u "$(SetupProjectFiles)"
      Pop $0
      ${NSD_CreateCheckbox} 0 101u 100% 23u "$(SetupMarkdown)"
      Pop $MarkdownCheckbox
      ${NSD_SetState} $MarkdownCheckbox $MarkdownAssociation
      ${NSD_OnClick} $MarkdownCheckbox MarkdownChanged
      nsDialogs::Show
    FunctionEnd

    Function MarkdownChanged
      Pop $0
      ${NSD_GetState} $0 $MarkdownAssociation
    FunctionEnd
  !macroend
!else
  LangString SetupRemoveTitle 2052 "卸载 Mardikor"
  LangString SetupRemoveTitle 1033 "Uninstall Mardikor"
  LangString SetupRemoveText 2052 "将从此电脑移除桌面编辑器及其命令行工具。"
  LangString SetupRemoveText 1033 "Remove the desktop editor and its command-line tools from this computer."
  LangString SetupRemoved 2052 "Mardikor 已卸载"
  LangString SetupRemoved 1033 "Mardikor has been uninstalled"
  !macro customUnWelcomePage
    !define MUI_PAGE_HEADER_TEXT "$(SetupRemoveTitle)"
    !define MUI_UNCONFIRMPAGE_TEXT_TOP "$(SetupRemoveText)"
    !insertmacro MUI_UNPAGE_CONFIRM
  !macroend
!endif

; Use the regular content area for completion, including the optional launch
; action and the two restart choices when Windows requires a reboot.
Var FinishChoice

!macro TextFinishPage PREFIX TITLE BODY
  PageEx ${PREFIX}custom
    PageCallbacks ${PREFIX}FinishShow ${PREFIX}FinishLeave
    Caption " "
  PageExEnd

  Function ${PREFIX}FinishShow
    !insertmacro MUI_HEADER_TEXT "${TITLE}" ""
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_SetText} $mui.Button.Next "$(MUI_BUTTONTEXT_FINISH)"
    ${If} ${RebootFlag}
      !ifdef BUILD_UNINSTALLER
        ${NSD_CreateLabel} 0 4u 100% 36u "$(MUI_UNTEXT_FINISH_INFO_REBOOT)"
      !else
        ${NSD_CreateLabel} 0 4u 100% 36u "$(MUI_TEXT_FINISH_INFO_REBOOT)"
      !endif
      Pop $0
      ${NSD_CreateRadioButton} 0 54u 100% 16u "$(MUI_TEXT_FINISH_REBOOTNOW)"
      Pop $FinishChoice
      ${NSD_Check} $FinishChoice
      ${NSD_CreateRadioButton} 0 76u 100% 16u "$(MUI_TEXT_FINISH_REBOOTLATER)"
      Pop $0
    ${Else}
      ${NSD_CreateLabel} 0 4u 100% 45u "${BODY}"
      Pop $0
      !ifndef BUILD_UNINSTALLER
        !ifndef HIDE_RUN_AFTER_FINISH
          ${NSD_CreateCheckbox} 0 56u 100% 18u "$(MUI_TEXT_FINISH_RUN)"
          Pop $FinishChoice
          ${NSD_Check} $FinishChoice
        !endif
      !endif
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function ${PREFIX}FinishLeave
    ${If} ${RebootFlag}
      ${NSD_GetState} $FinishChoice $0
      ${If} $0 == ${BST_CHECKED}
        Reboot
      ${EndIf}
      Return
    ${EndIf}
    !ifndef BUILD_UNINSTALLER
      !ifndef HIDE_RUN_AFTER_FINISH
        ${NSD_GetState} $FinishChoice $0
        ${If} $0 == ${BST_CHECKED}
          ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
        ${EndIf}
      !endif
    !endif
  FunctionEnd
!macroend

!ifndef BUILD_UNINSTALLER
  !macro customFinishPage
    !insertmacro MUI_PAGE_INIT
    !define MUI_FINISHPAGE
    !insertmacro TextFinishPage "" "$(SetupFinishTitle)" "$(SetupFinishText)"
  !macroend
!else
  ; electron-builder always emits MUI_UNPAGE_FINISH after customUninstallPage.
  ; Replace that final page so Modern UI never embeds its fallback wizard bitmap.
  !macroundef MUI_UNPAGE_FINISH
  !macro MUI_UNPAGE_FINISH
    !insertmacro MUI_UNPAGE_INIT
    !define MUI_UNFINISHPAGE
    !insertmacro TextFinishPage "un." "$(SetupRemoved)" "$(MUI_UNTEXT_FINISH_INFO_TEXT)"
  !macroend
!endif
