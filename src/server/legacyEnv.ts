// @test-skip: a side-effect import (see legacy.ts, tested there)
// Imported first by main.ts, so every module sees KAKSIN_* set from PAIRSPECTIVE_* / PAIRPILOT_*.
import { aliasLegacyEnv } from "./legacy";

aliasLegacyEnv(process.env);
