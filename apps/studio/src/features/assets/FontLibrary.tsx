import { useMock } from "../../state";
import { FontLibrarySurface } from "./FontLibrarySurface";
import { fontFamilies } from "./font-library-data";
import { loadFontFace, retryFontFace } from "./font-loader";

export { FontLibrarySurface } from "./FontLibrarySurface";

export function FontLibrary() {
  const { person, workspace } = useMock();
  return (
    <FontLibrarySurface
      key={`${person.id}:${workspace.id}`}
      sessionKey={`${person.id}:${workspace.id}`}
      families={workspace.id === "empty" ? [] : fontFamilies}
      load={(family, weight, retry) =>
        retry ? retryFontFace(family, weight) : loadFontFace(family, weight)
      }
    />
  );
}
