import cyparTheme from "../../../../server/presets/cypar-text.json";
import { normalizeMarkerConfigsSchema } from "@write/script-engine";

export const CYPAR_MARKER_THEME = {
  ...cyparTheme,
  configs: normalizeMarkerConfigsSchema(cyparTheme.configs),
};
