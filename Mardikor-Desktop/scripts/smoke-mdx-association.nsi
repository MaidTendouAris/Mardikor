; Compile from scripts with makensis after creating .test-artifacts.
; Exercise the shipping NSIS macros in a private per-process key, never Software\Classes.
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "..\.test-artifacts\mdx-association-test.exe"
!include "LogicLib.nsh"
!define APP_EXECUTABLE_FILENAME "Mardikor.exe"
!include "..\build-scripts\mdx-association.nsh"
!define ROOT "Software\Mardikor-Association-Smoke-$R9"
!define CLASSES "${ROOT}\Classes"
!define STATE "${ROOT}\Choices"

!macro CheckString KEY NAME EXPECTED CODE
  ClearErrors
  ReadRegStr $3 HKCU "${KEY}" "${NAME}"
  ${If} ${Errors}
  ${OrIf} $3 != '${EXPECTED}'
    SetErrorLevel ${CODE}
    Goto cleanup
  ${EndIf}
!macroend

Section
  SetShellVarContext current
  System::Call 'kernel32::GetCurrentProcessId() i.r0'
  StrCpy $R9 $0
  StrCpy $INSTDIR "$TEMP\Example App"
  WriteRegStr HKCU "${CLASSES}\.mdx" "" "Example.Previous"
  WriteRegStr HKCU "${CLASSES}\.mdx\OpenWithProgids" "Example.Previous" "untouched"
  WriteRegDWORD HKCU "${STATE}" "Markdown" 0

  ; Decline, then opt in. The quoted command must also work with spaces.
  !insertmacro RegisterMdxAssociation "${CLASSES}" "${STATE}" 0
  !insertmacro CheckString "${CLASSES}\.mdx" "" "Example.Previous" 11
  !insertmacro CheckString "${CLASSES}\${MDX_PROGID}\shell\open\command" "" '"$INSTDIR\Mardikor.exe" "%1"' 12
  !insertmacro CheckString "${CLASSES}\${MDX_PROGID}\DefaultIcon" "" "$INSTDIR\resources\icons\markdown.ico,0" 13
  !insertmacro RegisterMdxAssociation "${CLASSES}" "${STATE}" 1
  !insertmacro CheckString "${CLASSES}\.mdx" "" "${MDX_PROGID}" 14
  ReadRegDWORD $2 HKCU "${STATE}" "MDX"
  ${If} $2 != 1
    SetErrorLevel 15
    Goto cleanup
  ${EndIf}

  ; Upgrading twice must preserve the original owner. Opting out restores it.
  !insertmacro RegisterMdxAssociation "${CLASSES}" "${STATE}" 1
  !insertmacro RegisterMdxAssociation "${CLASSES}" "${STATE}" 0
  !insertmacro CheckString "${CLASSES}\.mdx" "" "Example.Previous" 16
  !insertmacro RegisterMdxAssociation "${CLASSES}" "${STATE}" 1
  !insertmacro RemoveMdxAssociation "${CLASSES}" "${STATE}"
  !insertmacro CheckString "${CLASSES}\.mdx" "" "Example.Previous" 17

  ; An external change wins over the saved default at uninstall time.
  !insertmacro RegisterMdxAssociation "${CLASSES}" "${STATE}" 1
  WriteRegStr HKCU "${CLASSES}\.mdx" "" "Example.New"
  !insertmacro RemoveMdxAssociation "${CLASSES}" "${STATE}"
  !insertmacro CheckString "${CLASSES}\.mdx" "" "Example.New" 18
  !insertmacro CheckString "${CLASSES}\.mdx\OpenWithProgids" "Example.Previous" "untouched" 19
  ReadRegDWORD $2 HKCU "${STATE}" "Markdown"
  ${If} $2 != 0
    SetErrorLevel 20
    Goto cleanup
  ${EndIf}
  ClearErrors
  ReadRegStr $3 HKCU "${CLASSES}\${MDX_PROGID}\shell\open\command" ""
  ${IfNot} ${Errors}
    SetErrorLevel 21
    Goto cleanup
  ${EndIf}
  SetErrorLevel 0
  cleanup:
  DeleteRegKey HKCU "${ROOT}"
SectionEnd
