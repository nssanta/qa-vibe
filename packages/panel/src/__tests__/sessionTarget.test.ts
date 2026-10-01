import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProjectDoc, TargetProfile } from "../api/projects";
import { defaultSessionCookie, resolveTargetHost } from "../target";

const preview: TargetProfile = {
  id: "preview",
  name: "Preview",
  env: "preview",
  webUrl: "https://app.preview.example.co.uk/login",
};
const live: TargetProfile = {
  id: "live",
  name: "Live",
  env: "prod",
  webUrl: "https://app.example.com",
};
const project = { targets: [preview, live] } as ProjectDoc;

test("cookie defaults preserve exact hostname, including nested public suffixes", () => {
  assert.deepEqual(defaultSessionCookie(project, preview, "preview"), {
    name: "session",
    domain: "app.preview.example.co.uk",
  });
});

test("a different environment never supplies a cookie domain or displayed host", () => {
  assert.deepEqual(defaultSessionCookie(project, live, "missing"), {
    name: "session",
    domain: "",
  });
  assert.equal(resolveTargetHost(project, live, "missing"), "missing");
});

test("ambiguous targets require exact selection while explicit domains are preserved", () => {
  const other = {
    ...preview,
    id: "other",
    webUrl: "https://other.example.com",
    sessionCookieDomain: ".example.com",
    sessionCookieName: "test_session",
  };
  const multiple = { targets: [preview, other] } as ProjectDoc;
  assert.equal(defaultSessionCookie(multiple, null, "preview").domain, "");
  assert.deepEqual(defaultSessionCookie(multiple, other, "preview"), {
    name: "test_session",
    domain: ".example.com",
  });
});

test("loopback addresses are not shortened into parent domains", () => {
  const local = { ...preview, webUrl: "http://127.0.0.1:3000" };
  assert.equal(
    defaultSessionCookie({ targets: [local] } as ProjectDoc, local, "preview")
      .domain,
    "127.0.0.1",
  );
});
