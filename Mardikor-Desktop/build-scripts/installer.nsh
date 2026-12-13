!include "${PROJECT_DIR}\build-scripts\shellnew.nsh"
!include "${PROJECT_DIR}\build-scripts\mdx-association.nsh"
!include "${PROJECT_DIR}\build-output\shellnew\media-extensions.nsh"

; Keep native dialogs crisp at the current monitor's DPI.
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2,system

LangString NewMarkdownDocument 1033 "Markdown Document"
LangString NewMarkdownDocument 2052 "Markdown 文档"
LangString NewMdkProject 1033 "MDK Project"
LangString NewMdkProject 2052 "MDK 工程"
LangString SetupPathWarning 1033 "Could not add mardikor to PATH. You can run mardikor.exe from the bin folder in the install directory."
LangString SetupPathWarning 2052 "无法注册 mardikor 命令。可在安装目录的 bin 文件夹直接运行 mardikor.exe。"

!define MD_ASSOC_KEY "Software\Mardikor\FileAssociations"
!define MD_PROGID "Mardikor.Markdown"
!define MEDIA_PROGID "Mardikor.Media"

!macro RegisterMediaOpenWith EXT
  WriteRegNone SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${MEDIA_PROGID}"
!macroend

!macro RemoveMediaOpenWith EXT
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${MEDIA_PROGID}"
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids"
!macroend

!macro SelectWizardLanguage
  System::Call 'kernel32::GetUserDefaultUILanguage() i.r0'
  ; NSIS matches primary language IDs, so explicitly use English for
  ; regional Chinese variants that use Traditional Chinese.
  ${If} $0 == ${LANG_SIMPCHINESE}
  ${OrIf} $0 == 4100 ; Simplified Chinese (Singapore)
    StrCpy $LANGUAGE ${LANG_SIMPCHINESE}
  ${Else}
    StrCpy $LANGUAGE ${LANG_ENGLISH}
  ${EndIf}
!macroend

!macro preInit
  !insertmacro SelectWizardLanguage
!macroend

!macro customUnInit
  !insertmacro SelectWizardLanguage
!macroend

!ifndef BUILD_UNINSTALLER
  Var MarkdownAssociation
  Var MdxAssociation
  Var AssociationScope
  Var ExistingInstallDirectory
  Var SetupScopePageVisited

  LangString SetupInstallTitle 1033 "Install Mardikor"
  LangString SetupInstallTitle 2052 "安装 Mardikor"
  LangString SetupUpgradeTitle 1033 "Upgrade Mardikor"
  LangString SetupUpgradeTitle 2052 "升级 Mardikor"
  LangString SetupInstallPath 1033 "Install to the following folder:"
  LangString SetupInstallPath 2052 "将安装到以下文件夹："
  LangString SetupUpgradePath 1033 "An existing installation was found and will be updated in place:"
  LangString SetupUpgradePath 2052 "检测到已安装的 Mardikor，将在原位置升级："
  LangString SetupAssociateMarkdown 1033 "Associate Markdown files (.md) with Mardikor"
  LangString SetupAssociateMarkdown 2052 "将 Markdown 文件（.md）关联到 Mardikor"
  LangString SetupAssociateMdx 1033 "Associate MDX files (.mdx) with Mardikor"
  LangString SetupAssociateMdx 2052 "将 MDX 文件（.mdx）关联到 Mardikor"
  LangString SetupInstallButton 1033 "&Install"
  LangString SetupInstallButton 2052 "安装(&I)"
  LangString SetupUpgradeButton 1033 "&Upgrade"
  LangString SetupUpgradeButton 2052 "升级(&U)"

  !include "nsDialogs.nsh"

  !macro customWelcomePage
    !ifndef INSTALL_MODE_PER_ALL_USERS
      ; Attach to the standard scope page without inserting a welcome page.
      !define MUI_PAGE_CUSTOMFUNCTION_LEAVE SetupScopePageLeave
      Function SetupScopePageLeave
        StrCpy $SetupScopePageVisited 1
      FunctionEnd
    !endif
  !macroend

  !macro customInstallMode
    ${IfNot} ${isForAllUsers}
    ${AndIfNot} ${isForCurrentUser}
      ${If} $perUserInstallationFolder == ""
      ${OrIfNot} ${FileExists} "$perUserInstallationFolder\${APP_EXECUTABLE_FILENAME}"
        StrCpy $hasPerUserInstallation "0"
      ${EndIf}
      ${If} $perMachineInstallationFolder == ""
      ${OrIfNot} ${FileExists} "$perMachineInstallationFolder\${APP_EXECUTABLE_FILENAME}"
        StrCpy $hasPerMachineInstallation "0"
      ${EndIf}
      ${If} $hasPerUserInstallation == "1"
      ${AndIf} $hasPerMachineInstallation == "0"
        StrCpy $isForceCurrentInstall "1"
      ${ElseIf} $hasPerMachineInstallation == "1"
      ${AndIf} $hasPerUserInstallation == "0"
        StrCpy $isForceMachineInstall "1"
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    ; Scope selection can restart the wizard with administrator privileges.
    ; Show the license once, after that step has completed.
    !insertmacro skipPageIfUpdated
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW SetupLicenseShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE SetupLicenseLeave
    !insertmacro MUI_PAGE_LICENSE "${PROJECT_DIR}\LICENSE"

    ; Keep the standard directory picker for fresh installs. Upgrades use the
    ; registered directory for the selected scope.
    !define MUI_PAGE_CUSTOMFUNCTION_PRE SetupDirectoryPre
    !insertmacro MUI_PAGE_DIRECTORY
    !insertmacro MUI_PAGE_INIT
    PageEx custom
      PageCallbacks SetupOptionsShow
      Caption " "
    PageExEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE NormalizeNewInstallDirectory

    Function SetupLicenseShow
      ${If} $SetupScopePageVisited != 1
        GetDlgItem $0 $HWNDPARENT 3 ; Back
        EnableWindow $0 0
        ShowWindow $0 ${SW_HIDE}
      ${EndIf}
    FunctionEnd

    Function SetupLicenseLeave
      GetDlgItem $0 $HWNDPARENT 3 ; Back
      EnableWindow $0 1
      ShowWindow $0 ${SW_SHOW}
    FunctionEnd

    Function SetupDirectoryPre
      ReadRegStr $ExistingInstallDirectory SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $ExistingInstallDirectory != ""
      ${AndIf} ${FileExists} "$ExistingInstallDirectory\${APP_EXECUTABLE_FILENAME}"
        StrCpy $INSTDIR $ExistingInstallDirectory
        Abort
      ${EndIf}
      StrCpy $ExistingInstallDirectory ""
    FunctionEnd

    Function NormalizeNewInstallDirectory
      ${If} $ExistingInstallDirectory == ""
        ${GetFileName} "$INSTDIR" $0
        ${If} $0 != "${APP_FILENAME}"
          StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function ReadDocumentAssociations
      ClearErrors
      ReadRegDWORD $MarkdownAssociation SHELL_CONTEXT "${MD_ASSOC_KEY}" "Markdown"
      ${If} ${Errors}
        StrCpy $MarkdownAssociation ${BST_CHECKED}
        ${If} ${isUpdated}
          StrCpy $MarkdownAssociation ${BST_UNCHECKED}
        ${EndIf}
      ${EndIf}
      ClearErrors
      ReadRegDWORD $MdxAssociation SHELL_CONTEXT "${MD_ASSOC_KEY}" "MDX"
      ${If} ${Errors}
        ; Never opt users into a new association during an unattended upgrade.
        StrCpy $MdxAssociation ${BST_CHECKED}
        ${If} ${isUpdated}
          StrCpy $MdxAssociation ${BST_UNCHECKED}
        ${EndIf}
      ${ElseIf} $MdxAssociation == ${BST_CHECKED}
        ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.mdx" ""
        ${If} $0 != "${MDX_PROGID}"
          StrCpy $MdxAssociation ${BST_UNCHECKED}
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function SetupOptionsShow
      ${If} $AssociationScope != $installMode
        StrCpy $AssociationScope $installMode
        StrCpy $MarkdownAssociation ${BST_CHECKED}
        StrCpy $MdxAssociation ${BST_CHECKED}
        ${If} $ExistingInstallDirectory != ""
          Call ReadDocumentAssociations
        ${EndIf}
      ${EndIf}

      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}

      ${If} $ExistingInstallDirectory == ""
        !insertmacro MUI_HEADER_TEXT "$(SetupInstallTitle)" ""
        StrCpy $1 "$(SetupInstallPath)"
        ${NSD_SetText} $mui.Button.Next "$(SetupInstallButton)"
      ${Else}
        !insertmacro MUI_HEADER_TEXT "$(SetupUpgradeTitle)" ""
        StrCpy $1 "$(SetupUpgradePath)"
        ${NSD_SetText} $mui.Button.Next "$(SetupUpgradeButton)"
      ${EndIf}
      ${NSD_CreateLabel} 0 5u 100% 19u "$1"
      Pop $0

      Push $INSTDIR
      Call NormalizeNewInstallDirectory
      ${NSD_CreateText} 0 26u 100% 15u "$INSTDIR"
      Pop $0
      Pop $INSTDIR
      ${NSD_Edit_SetReadOnly} $0 1

      ${NSD_CreateCheckbox} 0 55u 100% 20u "$(SetupAssociateMarkdown)"
      Pop $0
      ${NSD_SetState} $0 $MarkdownAssociation
      ${NSD_OnClick} $0 MarkdownAssociationChanged
      ${NSD_CreateCheckbox} 0 78u 100% 20u "$(SetupAssociateMdx)"
      Pop $0
      ${NSD_SetState} $0 $MdxAssociation
      ${NSD_OnClick} $0 MdxAssociationChanged
      nsDialogs::Show
    FunctionEnd

    Function MdxAssociationChanged
      Pop $0
      ${NSD_GetState} $0 $MdxAssociation
    FunctionEnd

    Function MarkdownAssociationChanged
      Pop $0
      ${NSD_GetState} $0 $MarkdownAssociation
    FunctionEnd
  !macroend
!endif

!macro customInit
  ${If} ${isUpdated}
    # Older app versions pass --updated without /S.
    SetSilent silent
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !ifndef ONE_CLICK
        ${If} $hasPerUserInstallation == "1"
        ${AndIf} $hasPerMachineInstallation == "1"
          ReadEnvStr $0 "MARDIKOR_UPDATE_INSTALL_DIR"
          ${If} $0 == $perMachineInstallationFolder
          ${OrIf} ${UAC_IsInnerInstance}
            !insertmacro setInstallModePerAllUsers
          ${Else}
            # Keep the per-user selection made by initMultiUser. Otherwise the
            # assisted installer promotes any silent update to machine scope.
            StrCpy $hasPerMachineInstallation "0"
          ${EndIf}
        ${EndIf}
      !endif
    !endif
  ${EndIf}
!macroend

!macro RemoveMarkdownAssociation
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.md" ""
  ${If} $0 == "${MD_PROGID}"
    ReadRegStr $1 SHELL_CONTEXT "${MD_ASSOC_KEY}" "PreviousMarkdown"
    ${If} $1 == ""
      DeleteRegValue SHELL_CONTEXT "Software\Classes\.md" ""
    ${Else}
      WriteRegStr SHELL_CONTEXT "Software\Classes\.md" "" "$1"
    ${EndIf}
  ${EndIf}
  !insertmacro APP_UNASSOCIATE "md" "${MD_PROGID}"
!macroend

!macro customInstall
  Push $OUTDIR
  SetOutPath "$INSTDIR\bin"
  File "${PROJECT_DIR}\build-output\cli\mardikor.exe"
  File "${PROJECT_DIR}\build-output\cli\package\bin\mardikor.cjs"
  File "${PROJECT_DIR}\build-output\cli\package\UNICODE-LICENSE.txt"
  Pop $2
  SetOutPath "$INSTDIR\resources\shellnew"
  File "${PROJECT_DIR}\build-output\shellnew\Blank.mdk"
  SetOutPath "$2"
  nsExec::ExecToStack '"$INSTDIR\bin\mardikor.exe" --register-path "$installMode"'
  Pop $0
  Pop $1
  ${If} $0 != "0"
    DetailPrint "CLI PATH registration failed: $1"
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(SetupPathWarning)$\r$\n$1" /SD IDOK
  ${EndIf}
  ; Silent installs skip the options page. Read the saved choice in the
  ; final install scope after any elevation or scope selection.
  ${If} $AssociationScope != $installMode
    Call ReadDocumentAssociations
  ${EndIf}
  ${If} $MarkdownAssociation == 1
    ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.md" ""
    ${If} $0 != "${MD_PROGID}"
      WriteRegStr SHELL_CONTEXT "${MD_ASSOC_KEY}" "PreviousMarkdown" "$0"
    ${EndIf}
    !insertmacro APP_ASSOCIATE "md" "${MD_PROGID}" "Markdown document" "$INSTDIR\resources\icons\markdown.ico,0" "Open with Mardikor" '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\"'
  ${Else}
    !insertmacro RemoveMarkdownAssociation
  ${EndIf}
  WriteRegDWORD SHELL_CONTEXT "${MD_ASSOC_KEY}" "Markdown" $MarkdownAssociation
  WriteRegStr SHELL_CONTEXT "Software\Classes\${MEDIA_PROGID}" "" "Mardikor"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${MEDIA_PROGID}\shell\open\command" "" '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\"'
  !insertmacro RegisterMdxAssociation "Software\Classes" "${MD_ASSOC_KEY}" $MdxAssociation
  !insertmacro StandaloneMediaExtensions RegisterMediaOpenWith
  # A previously unregistered extension needs a file type for Explorer's New
  # menu. This fallback contains a description only, with no open command.
  ReadRegStr $0 HKCR ".md" ""
  ${If} $0 == ""
    WriteRegStr SHELL_CONTEXT "${SHELLNEW_CLASSES}\.md" "" "${MARKDOWN_FILE_TYPE}"
    WriteRegStr SHELL_CONTEXT "${SHELLNEW_CLASSES}\${MARKDOWN_FILE_TYPE}" "" "$(NewMarkdownDocument)"
  ${EndIf}
  !insertmacro RegisterShellNew "md" "NullFile" "" "$(NewMarkdownDocument)" "markdown.ico"
  !insertmacro EnsureMarkdownShellNewTypeName "$(NewMarkdownDocument)"
  !insertmacro RegisterShellNew "mdk" "FileName" "$INSTDIR\resources\shellnew\Blank.mdk" "$(NewMdkProject)" "mdk-default.ico"
  !insertmacro UPDATEFILEASSOC
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Mardikor.Prelaunch"
    ${If} ${FileExists} "$INSTDIR\bin\mardikor.exe"
      nsExec::ExecToStack '"$INSTDIR\bin\mardikor.exe" --unregister-path "$installMode"'
      Pop $0
      Pop $1
      ${If} $0 != "0"
        DetailPrint "CLI PATH removal failed: $1"
      ${EndIf}
    ${EndIf}
    !insertmacro RemoveMarkdownAssociation
    !insertmacro RemoveMdxAssociation "Software\Classes" "${MD_ASSOC_KEY}"
    !insertmacro StandaloneMediaExtensions RemoveMediaOpenWith
    DeleteRegKey SHELL_CONTEXT "Software\Classes\${MEDIA_PROGID}"
    !insertmacro RemoveShellNew "md" "NullFile" "" "markdown.ico"
    ReadRegStr $0 HKCR ".md\ShellNew" "MardikorInstallDir"
    ${If} $0 == ""
      !insertmacro RestoreMarkdownShellNewTypeName
    ${EndIf}
    !insertmacro RemoveShellNew "mdk" "FileName" "$INSTDIR\resources\shellnew\Blank.mdk" "mdk-default.ico"
    ReadRegStr $0 SHELL_CONTEXT "${SHELLNEW_CLASSES}\.md" ""
    ${If} $0 == "${MARKDOWN_FILE_TYPE}"
      DeleteRegValue SHELL_CONTEXT "${SHELLNEW_CLASSES}\.md" ""
    ${EndIf}
    DeleteRegValue SHELL_CONTEXT "${SHELLNEW_CLASSES}\${MARKDOWN_FILE_TYPE}" ""
    DeleteRegKey /ifempty SHELL_CONTEXT "${SHELLNEW_CLASSES}\${MARKDOWN_FILE_TYPE}"
    DeleteRegKey /ifempty SHELL_CONTEXT "${SHELLNEW_CLASSES}\.md"
    DeleteRegKey SHELL_CONTEXT "${MD_ASSOC_KEY}"
    !insertmacro UPDATEFILEASSOC
  ${EndIf}
!macroend
