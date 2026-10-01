import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "atlas.order-persistence",
  title: "Atlas · demo order persists",
  description:
    "A local-only demo order survives reload; no account, payment or real order is created.",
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
      text: "Submitting the form displays the synthetic customer name.",
    },
    {
      text: "Reload restores the same result from localStorage.",
    },
  ],
  tags: ["atlas", "local-fixture"],
});
