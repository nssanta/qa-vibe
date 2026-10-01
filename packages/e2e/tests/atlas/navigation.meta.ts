import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "atlas.navigation",
  title: "Atlas · details navigation",
  description:
    "The fixture details link updates the route, and browser Back returns to the form.",
  kind: "auto",
  suites: ["smoke", "daily"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: {
    local: "full",
    dev: "full",
    prod: "skip",
  },
  checks: [
    {
      text: "Product details navigates to /details.",
    },
    {
      text: "Back returns to the root route with the form available.",
    },
  ],
  tags: ["atlas", "local-fixture"],
});
