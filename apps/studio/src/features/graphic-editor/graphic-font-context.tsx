import { createContext, type ReactNode, useContext } from "react";
import { fontFamilies, type SpecimenFamily } from "../assets/font-library-data";
export const GraphicFontContext = createContext<SpecimenFamily[]>(fontFamilies);
export const useGraphicFontFamilies = () => useContext(GraphicFontContext);
export function GraphicFontProvider({
  families,
  children,
}: {
  families: SpecimenFamily[];
  children: ReactNode;
}) {
  return (
    <GraphicFontContext.Provider value={families}>
      {children}
    </GraphicFontContext.Provider>
  );
}
