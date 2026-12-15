#!/bin/sh
# The home runner's job-completed hook (docs/home-runner.md): the same clean-up as before a job, after every job.
exec /bin/sh /usr/local/hecate-ci/hooks/cleanup.sh
