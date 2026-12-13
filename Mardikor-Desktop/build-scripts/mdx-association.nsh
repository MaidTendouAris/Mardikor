!define MDX_PROGID "Mardikor.MDX"

; Only restore the previous default if this installation still owns it.
; Windows UserChoice and other applications' Open With entries are left alone.
!macro RestoreMdxDefault CLASSES STATE
  ReadRegStr $0 SHELL_CONTEXT "${CLASSES}\.mdx" ""
  ${If} $0 == "${MDX_PROGID}"
    ReadRegStr $1 SHELL_CONTEXT "${STATE}" "PreviousMDX"
    ${If} $1 == ""
      DeleteRegValue SHELL_CONTEXT "${CLASSES}\.mdx" ""
    ${Else}
      WriteRegStr SHELL_CONTEXT "${CLASSES}\.mdx" "" "$1"
    ${EndIf}
  ${EndIf}
  DeleteRegValue SHELL_CONTEXT "${STATE}" "PreviousMDX"
!macroend

!macro RegisterMdxAssociation CLASSES STATE SELECTED
  ; Keep Mardikor available via Open With even when the default is declined.
  WriteRegStr SHELL_CONTEXT "${CLASSES}\${MDX_PROGID}" "" "MDX Document"
  WriteRegStr SHELL_CONTEXT "${CLASSES}\${MDX_PROGID}\DefaultIcon" "" "$INSTDIR\resources\icons\markdown.ico,0"
  WriteRegStr SHELL_CONTEXT "${CLASSES}\${MDX_PROGID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "${CLASSES}\${MDX_PROGID}\shell\open\command" "" '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\"'
  WriteRegNone SHELL_CONTEXT "${CLASSES}\.mdx\OpenWithProgids" "${MDX_PROGID}"
  ${If} ${SELECTED} == 1
    ReadRegStr $0 SHELL_CONTEXT "${CLASSES}\.mdx" ""
    ${If} $0 != "${MDX_PROGID}"
      WriteRegStr SHELL_CONTEXT "${STATE}" "PreviousMDX" "$0"
      WriteRegStr SHELL_CONTEXT "${CLASSES}\.mdx" "" "${MDX_PROGID}"
    ${EndIf}
  ${Else}
    !insertmacro RestoreMdxDefault "${CLASSES}" "${STATE}"
  ${EndIf}
  WriteRegDWORD SHELL_CONTEXT "${STATE}" "MDX" ${SELECTED}
!macroend

!macro RemoveMdxAssociation CLASSES STATE
  !insertmacro RestoreMdxDefault "${CLASSES}" "${STATE}"
  DeleteRegValue SHELL_CONTEXT "${CLASSES}\.mdx\OpenWithProgids" "${MDX_PROGID}"
  ; /ifempty only checks for subkeys. Never remove the shared extension key
  ; or the OpenWithProgids key, which may contain other applications' values.
  DeleteRegKey SHELL_CONTEXT "${CLASSES}\${MDX_PROGID}"
  DeleteRegValue SHELL_CONTEXT "${STATE}" "MDX"
!macroend
