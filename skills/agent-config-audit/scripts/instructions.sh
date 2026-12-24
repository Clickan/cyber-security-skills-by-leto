#!/bin/sh
. "$(dirname "$0")/lib.sh"
validate_target "$@"
run_check instructions
