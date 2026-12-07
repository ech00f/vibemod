"""No runner until the independently owned private control contract is frozen."""
import sys

sys.stderr.write('Runtime manager runner disabled: private control transport is not configured.\n')
raise SystemExit(2)
