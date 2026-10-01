import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "atlas.smoke",
  title: "Atlas · page and form smoke",
  description:
    "The synthetic store loads with its labelled form and no page errors.",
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
      text: "The store heading, labelled input, submit button and initial status are visible.",
    },
    {
      text: "No uncaught page errors occur.",
    },
  ],
  tags: ["atlas", "local-fixture"],
});
