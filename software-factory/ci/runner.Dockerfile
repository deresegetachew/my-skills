# The heavy runners' image (#60), built on this machine by `factory ci install`: GitHub's runner image plus the
# tools the project's jobs would otherwise download on every job, so `actions/setup-node`, pnpm and
# `playwright install` find them already there.
#   NODE_VERSION        from .nvmrc ("24", "24.1" or "24.1.0"): the newest matching release, in the tool cache that
#                       actions/setup-node looks in first (/opt/hostedtoolcache/node/<version>/<arch>)
#   PNPM_VERSION        from package.json's packageManager: activated with corepack
#   PLAYWRIGHT_VERSION  from the lockfile: its Chromium and the system libraries it needs, in /ms-playwright
# Each is skipped when empty. Nothing here is a secret, and nothing from a job is ever written back into it.
# GitHub's runner, named only here: loop.sh and ci.sh read this line for the light lane too. Keep it at what GitHub sends:
# with an older one every job downloads the update (140 to 230 MB) and throws it away. `factory ci status` says so.
ARG RUNNER_VERSION=2.338.2
FROM ghcr.io/actions/actions-runner:${RUNNER_VERSION}
ARG NODE_VERSION=
ARG PNPM_VERSION=
ARG PLAYWRIGHT_VERSION=
# What it was built for: `factory ci status` compares these with the checkout and says when to rebuild.
LABEL factory.node="$NODE_VERSION" factory.pnpm="$PNPM_VERSION" factory.playwright="$PLAYWRIGHT_VERSION"
USER root
ENV RUNNER_TOOL_CACHE=/opt/hostedtoolcache \
    AGENT_TOOLSDIRECTORY=/opt/hostedtoolcache \
    COREPACK_HOME=/opt/corepack \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    FACTORY_CI_IMAGE=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils unzip git \
 && rm -rf /var/lib/apt/lists/*
# Bun, which install-tools.sh runs its small scripts with (the factory has no Python, #252). One pinned release from
# GitHub, the binary only, in /usr/local/bin.
ARG BUN_VERSION=1.4.4
RUN case "$(dpkg --print-architecture)" in arm64) bun_arch=aarch64 ;; *) bun_arch=x64 ;; esac \
 && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-linux-$bun_arch.zip" \
 && unzip -q -j /tmp/bun.zip "bun-linux-$bun_arch/bun" -d /usr/local/bin \
 && chmod 755 /usr/local/bin/bun && rm -f /tmp/bun.zip && bun --version
COPY install-tools.sh /tmp/install-tools.sh
RUN NODE_VERSION="$NODE_VERSION" PNPM_VERSION="$PNPM_VERSION" PLAYWRIGHT_VERSION="$PLAYWRIGHT_VERSION" \
    bash /tmp/install-tools.sh && rm -f /tmp/install-tools.sh
# Owned by the runner user, who runs the jobs: Playwright's install takes a lock and writes links in
# /ms-playwright even when the browser is there. Safe, since the container is new for every job.
RUN mkdir -p /opt/hostedtoolcache /opt/corepack /ms-playwright \
 && chown -R runner:runner /opt/hostedtoolcache /opt/corepack /ms-playwright
# ci.imageScript: the project's own script (project-tools.sh), for a tool its jobs would download each time. It runs as a job
# step would: it installs below $RUNNER_TEMP and writes folders to $GITHUB_PATH. Their commands land on every job's PATH.
# Copied only here, so a changed or removed script keeps the layers above. install-tools.sh is there because a COPY needs a file.
COPY install-tools.sh project-tools.sh* /tmp/
RUN [ ! -f /tmp/project-tools.sh ] || { mkdir -p /opt/project-tools \
 && RUNNER_TEMP=/opt/project-tools GITHUB_PATH=/tmp/project-tools.path bash /tmp/project-tools.sh \
 && while read -r dir || [ -n "$dir" ]; do ln -s "$dir"/* /usr/local/bin/ || exit 1; done < /tmp/project-tools.path \
 && chmod -R a+rX,go-w /opt/project-tools && rm -f /tmp/project-tools.*; } && rm -f /tmp/install-tools.sh
USER runner
