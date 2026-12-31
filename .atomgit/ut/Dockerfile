# Copyright 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Prepare the image outside the PR job from a reviewed checkout.
#   context=$(mktemp -d)
#   git archive --format=tar HEAD -o "$context/source.tar"
#   docker build -f .atomgit/ut/Dockerfile -t arsi-ut:local "$context"
# Pin ARSI_UT_IMAGE to the published digest. Refresh it for dependency changes.
FROM swr.cn-north-4.myhuaweicloud.com/atlas-ci/common@sha256:9ea0de4854b79a24582e7590fd13ef80f304721fe0d71642be103c86049fdb11 AS runtime
ENV PATH="/opt/node/bin:${PATH}" HOME=/opt/ut-home CI=true \
    pnpm_config_registry=https://repo.huaweicloud.com/repository/npm/ \
    pnpm_config_fetch_timeout=600000
RUN set -eu; \
    archive=node-v24.22.1-linux-x64.tar.xz; \
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 180 "https://mirrors.huaweicloud.com/nodejs/v24.22.1/$archive" -o "/tmp/$archive"; \
    echo "6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6  /tmp/$archive" | sha256sum -c -; \
    mkdir -p /opt/node; \
    tar -xJf "/tmp/$archive" --no-same-owner --strip-components=1 -C /opt/node; \
    rm "/tmp/$archive"; \
    corepack enable pnpm; \
    install -d -o nobody -g nogroup /opt/ut-home /work
USER nobody
WORKDIR /work

FROM runtime AS seed
# Prepare packages only from a trusted base checkout, outside the PR test job.
RUN --mount=type=bind,source=source.tar,target=/tmp/source.tar \
    set -eu; tar -xf /tmp/source.tar; node -v; pnpm -v; \
    timeout 1500 pnpm install --frozen-lockfile; \
    sha256sum package.json pnpm-lock.yaml pnpm-workspace.yaml > "$HOME/ut-inputs.sha256"

FROM runtime AS tools
USER root
RUN set -eu; \
    echo 'deb https://repo.huaweicloud.com/debian/ trixie main' > /tmp/ripgrep.list; \
    apt-get -o Dir::Etc::sourcelist=/tmp/ripgrep.list -o Dir::Etc::sourceparts=- -o Acquire::Retries=2 -o Acquire::https::Timeout=45 update; \
    apt-get -o Dir::Etc::sourcelist=/tmp/ripgrep.list -o Dir::Etc::sourceparts=- -o Acquire::Retries=2 -o Acquire::https::Timeout=45 install -y --no-install-recommends ripgrep; \
    rg --version

FROM runtime
COPY --from=seed --chown=nobody:nogroup /opt/ut-home/.cache/node/corepack/ /opt/ut-home/.cache/node/corepack/
COPY --from=seed --chown=nobody:nogroup /opt/ut-home/.cache/pnpm/ /opt/ut-home/.cache/pnpm/
COPY --from=seed --chown=nobody:nogroup /opt/ut-home/.local/share/pnpm/store/ /opt/ut-home/.local/share/pnpm/store/
COPY --from=seed --chown=nobody:nogroup /opt/ut-home/ut-inputs.sha256 /opt/ut-home/ut-inputs.sha256
ENV COREPACK_ENABLE_NETWORK=0 pnpm_config_offline=true npm_config_offline=true
COPY --from=tools /usr/bin/rg /usr/local/bin/rg
RUN rg --version
