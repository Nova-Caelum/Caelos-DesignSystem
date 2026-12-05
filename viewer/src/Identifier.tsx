// Preserve the identifier's text; offer wrapping only at code boundaries:
// before a separator that leads into more identifier, never at a decimal point.
export function identifierText(value: string) {
  return value.split(/(?=[-_/]\w)|(?<!\d)(?=\.\w)|(?=\.[A-Za-z_])|(?<=[a-z])(?=[A-Z])/u)
    .flatMap((part, index) => index ? [<wbr key={index} />, part] : [part]);
}
