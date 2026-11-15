import { initializeLocale } from "./i18n";

void initializeLocale().then(() => {
  if (import.meta.env.MODE === "reference") {
    void import("./reference-main");
  } else {
    void import("./connected/main");
  }
});
