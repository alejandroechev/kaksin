// @test-skip: a side-effect import (see legacy.ts, tested there)
// Imported first by main.ts, so every module sees PAIRSPECTIVE_* set from PAIRPILOT_*.
import { aliasLegacyEnv } from "./legacy";

aliasLegacyEnv(process.env);
