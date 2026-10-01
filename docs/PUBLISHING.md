# Public-release checklist

Use this checklist before sharing a fork, publishing a release, or changing
repository visibility. It is a maintenance guide, not a security certification
or a substitute for confirming ownership of the material being published.

## Review the whole publication surface

- Review tracked code, examples, configuration, documentation, images and Git
  commit metadata. Use only synthetic or permission-cleared sample data
- Check every branch and tag you intend to publish, including deleted files in
  their reachable history. Removing a file in the latest commit does not remove
  earlier copies
- Review release attachments, issues, pull requests, uploaded reports and other
  hosted artifacts separately; a local Git scan does not cover those surfaces
- Keep local credentials, browser storage, databases, reports, traces, logs,
  HAR files and raw test output out of version control. Artifacts can contain
  private data even when source code is clean

## Check for secrets without printing them

Run the lightweight current-tree guard:

```bash
npm run check:secrets
```

For a full reachable-history pass, install [Gitleaks](https://github.com/gitleaks/gitleaks)
from its official distribution, fetch the relevant remote branches/tags, and
run the following in a complete, non-shallow clone:

```bash
gitleaks git --log-opts="--all --full-history" --redact=100 --ignore-gitleaks-allow
```

Review each finding. A deliberately invalid test value may be a false positive;
a password beside a real service connection must not be dismissed simply
because it appears in a test. Keep reports private and redacted. Never test a
suspected credential against a remote service just to see whether it works.

If a plausible credential is found, pause publication and have the owner review
and rotate/revoke it as appropriate. Agree on a history-cleanup or clean-export
plan before changing refs. History rewriting affects collaborators and requires
explicit approval; it cannot revoke a credential or erase copies others hold.
Repeat the scan after remediation. No scanner can prove that all sensitive
material has been found.

## Confirm licenses and provenance

- Choose an explicit project license only after the owner confirms the rights
  to the code. This repository currently has no repository-level `LICENSE`
- Review product-specific code and `packs/maracuya` separately. Source commits
  and checksums establish identity, not redistribution permission
- Keep upstream copyright and license notices. See
  [third-party notices](../THIRD_PARTY_NOTICES.md), including the fonts shipped
  with the panel. Regenerate notices when dependencies change
- Keep screenshots genuinely attributable: synthetic local demo history,
  executed local results and external practice-site evidence are labelled in
  the READMEs and [example guide](examples/the-internet/README.md)

## Verify the version being shared

```bash
npm ci
npm run check
npm run test:platform
npm audit
```

Inspect both README languages, relative links, actual screenshots, and the
public configuration examples. Record the tested commit and the integrations
that were not exercised. The [verification matrix](VERIFICATION.md) explains
the current coverage boundaries. Publish only after outstanding credential,
privacy, provenance and license decisions are resolved by the maintainer.
