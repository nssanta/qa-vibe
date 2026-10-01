import { defineScenario } from "../defineScenario.js";

/** Reusable review prompts. Apply only to a target and actions you may test. */
export const manualChecklist = [
  {
    id: "manual.web.responsive-layout",
    title: "Responsive layout and readable content",
    checks: [
      "Review the target at desktop and mobile widths; content stays readable without unintended horizontal scrolling.",
      "Check long labels, empty states and enlarged text without clipped controls.",
    ],
  },
  {
    id: "manual.web.keyboard-navigation",
    title: "Keyboard navigation and focus",
    checks: [
      "Reach interactive controls using Tab and confirm the focus indicator is visible.",
      "Operate menus and dialogs with the keyboard; closing a dialog restores focus to its trigger.",
    ],
  },
  {
    id: "manual.web.form-feedback",
    title: "Form validation and submission feedback",
    checks: [
      "Use synthetic data on an authorized test target and verify required-field errors identify the affected fields.",
      "Verify a successful submission gives clear feedback and repeated clicks do not cause duplicate changes.",
    ],
  },
  {
    id: "manual.web.failure-recovery",
    title: "Loading, failure and retry states",
    checks: [
      "Verify loading and empty states explain what is happening.",
      "Simulate an allowed network failure and confirm a readable error and working retry without lost input.",
    ],
  },
  {
    id: "manual.web.navigation",
    title: "Navigation and browser history",
    checks: [
      "Open a supported deep link directly, then use Back, Forward and Refresh.",
      "Confirm unknown routes provide a useful recovery path and links lead to the intended destination.",
    ],
  },
  {
    id: "manual.web.session-boundaries",
    title: "Session and project boundaries",
    checks: [
      "With authorized synthetic accounts, verify access-controlled content is unavailable after sign-out.",
      "Switch projects or accounts and confirm data and draft state stay in their intended scope.",
    ],
  },
  {
    id: "manual.web.accessible-content",
    title: "Accessible labels and status updates",
    checks: [
      "Check that controls have useful accessible names and errors do not rely on color alone.",
      "Review heading order, alternative text and announcements for important status changes.",
    ],
  },
].map(({ checks, ...item }) =>
  defineScenario({
    ...item,
    description:
      "Adapt this universal review to the product, agreed scope and safe test data.",
    kind: "manual",
    suites: ["manual", "daily"],
    platforms: ["web"],
    envPolicy: { local: "full", dev: "safe", prod: "skip" },
    checks: checks.map((text) => ({ text })),
    tags: ["universal", "manual-review"],
  }),
);
