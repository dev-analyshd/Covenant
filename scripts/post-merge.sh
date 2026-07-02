#!/bin/bash
set -e
pnpm install --no-frozen-lockfile
cd artifacts/api-server && node build.mjs && cd ../..
