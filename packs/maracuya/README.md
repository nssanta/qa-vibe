# Maracuya test pack

`source-v8/` is an immutable source-only snapshot of the real acceptance suite.
It deliberately contains no environment files, browser state, credentials,
reports or dependencies. Platform runtime configuration and credentials come
from the project target and encrypted vault.

The default OTP provider for platform runs is HITL. Grafana is an optional
domain adapter and is never required by the generic platform.
