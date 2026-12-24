#!/bin/sh
node "$(dirname "$0")/trivy-scan.mjs" "$@"
