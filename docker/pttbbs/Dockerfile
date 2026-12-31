# syntax=docker/dockerfile:1.7
ARG DEBIAN_VERSION=trixie

FROM docker.io/library/debian:${DEBIAN_VERSION} AS builder

ARG PTTBBS_REPO=https://github.com/ptt/pttbbs.git
ARG PTTBBS_REF=aba147c577b7908815444c25bfad4751163aabcd
ARG PTTBBS_PROFILE=classic

ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Asia/Taipei

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        make \
        clang \
        gcc \
        g++ \
        libc6-dev \
        ca-certificates \
        git \
        pkg-config \
        python3 \
        python-is-python3 \
        libevent-dev \
        golang-go \
        tzdata \
    && ln -snf /usr/share/zoneinfo/Asia/Taipei /etc/localtime \
    && echo Asia/Taipei > /etc/timezone \
    && groupadd --gid 99 bbs \
    && useradd -m -g bbs -s /bin/bash --uid 9999 bbs

USER bbs
WORKDIR /home/bbs
ENV BBSHOME=/home/bbs
ENV GOMODCACHE=/home/bbs/.cache/go-mod
ENV GOCACHE=/home/bbs/.cache/go-build

RUN mkdir -p /home/bbs/pttbbs /home/bbs/.cache \
    && cd /home/bbs/pttbbs \
    && git init \
    && git remote add origin "${PTTBBS_REPO}" \
    && git fetch --depth 1 origin "${PTTBBS_REF}" \
    && git checkout --detach FETCH_HEAD

COPY --chown=bbs:bbs pttbbs.conf.append /tmp/pttbbs.conf.append
COPY --chown=bbs:bbs patches /tmp/patches

# On Linux AArch64, wchar_t and char default to unsigned (unlike x86_64), so export
# EXT_CFLAGS (appended to by pttbbs.mk) with -fsigned-char and -Wno-error=sign-compare
# to avoid -Werror,-Wsign-compare in common/sys/wcwidth.c and signed-char Big5 bugs.
RUN --mount=type=cache,target=/home/bbs/.cache/go-mod,uid=9999,gid=99 \
    --mount=type=cache,target=/home/bbs/.cache/go-build,uid=9999,gid=99 \
    set -eux; \
    cd /home/bbs/pttbbs; \
    if git apply --check /tmp/patches/fs-mail-utf8-export.patch 2>/dev/null; then \
      git apply /tmp/patches/fs-mail-utf8-export.patch; \
    elif grep -q 'bof_text_export' site/adapter/fs/mail.c || ! grep -q 'home_mail_end(&hm, req->bbs_owner, req->bbs_title' site/adapter/fs/mail.c; then \
      echo "Skipping fs-mail-utf8-export.patch (already changed upstream in site/adapter/fs/mail.c)"; \
    else \
      echo "Failed to apply fs-mail-utf8-export.patch cleanly" >&2; \
      exit 1; \
    fi; \
    cp sample/pttbbs.conf pttbbs.conf; \
    cat /tmp/pttbbs.conf.append >> pttbbs.conf; \
    if [ "${PTTBBS_PROFILE}" = "nest" ]; then \
      printf '\n#undef USE_COMMENTD\n#define CONFIG_MAILBOX 1\n#define CONFIG_NEST 1\n#define CONFIG_RATING 1\n#define CONFIG_COMMENT_EDIT 1\n' >> pttbbs.conf; \
    elif [ "${PTTBBS_PROFILE}" != "classic" ]; then \
      echo "Unsupported PTTBBS_PROFILE=${PTTBBS_PROFILE} (expected classic or nest)" >&2; \
      exit 1; \
    fi; \
    if [ "$(uname -m)" = "aarch64" ]; then \
      export EXT_CFLAGS="-fsigned-char -Wno-error=sign-compare ${EXT_CFLAGS:-}"; \
    fi; \
    make -j"$(nproc)" all; \
    make install; \
    make -C sample BBSHOME=/home/bbs install; \
    if [ "${PTTBBS_PROFILE}" = "nest" ] && [ -f /home/bbs/etc/nest.svc.conf ]; then \
      sed -i 's/^cache_size_mb = 256$/cache_size_mb = 64/' /home/bbs/etc/nest.svc.conf; \
    fi; \
    if [ -f sample/etc/reg.methods ] && [ ! -f /home/bbs/etc/reg.methods ]; then \
      cp sample/etc/reg.methods /home/bbs/etc/reg.methods; \
    fi; \
    printf '%s\n' "${PTTBBS_REF}" > /home/bbs/.pttbbs-ref; \
    printf '%s\n' "${PTTBBS_PROFILE}" > /home/bbs/.pttbbs-profile; \
    rm -rf /tmp/pttbbs.conf.append /tmp/patches

# Compile our small pure-ASCII seeding helper in its own layer so seed tweaks reuse the cached pttbbs build.
COPY --chown=bbs:bbs minptt_seed.c /home/bbs/pttbbs/util/minptt_seed.c
RUN set -eux; \
    cd /home/bbs/pttbbs; \
    if [ "$(uname -m)" = "aarch64" ]; then \
      export EXT_CFLAGS="-fsigned-char -Wno-error=sign-compare ${EXT_CFLAGS:-}"; \
    fi; \
    make -C util CPROG_WITH_UTIL="minptt_seed" minptt_seed; \
    install -c -m 755 util/minptt_seed /home/bbs/bin/minptt_seed; \
    rm -rf /home/bbs/pttbbs

COPY --chown=bbs:bbs --chmod=0755 entrypoint.sh /home/bbs/entrypoint.sh

FROM docker.io/library/debian:${DEBIAN_VERSION}-slim AS runtime

ARG PTTBBS_PROFILE=classic
ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Asia/Taipei
ENV BBSHOME=/home/bbs
ENV PTTBBS_PROFILE=${PTTBBS_PROFILE}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libevent-2.1-7t64 \
        ca-certificates \
        procps \
        tzdata \
    && ln -snf /usr/share/zoneinfo/Asia/Taipei /etc/localtime \
    && echo Asia/Taipei > /etc/timezone \
    && apt-get clean \
    && rm -rf /var/cache/apt/archives /var/lib/apt/lists/* \
    && groupadd --gid 99 bbs \
    && useradd -m -g bbs -s /bin/bash --uid 9999 bbs

COPY --from=builder --chown=bbs:bbs /home/bbs/bin /home/bbs/bin
COPY --from=builder --chown=bbs:bbs /home/bbs/etc /home/bbs/etc
COPY --from=builder --chown=bbs:bbs /home/bbs/.pttbbs-ref /home/bbs/.pttbbs-ref
COPY --from=builder --chown=bbs:bbs /home/bbs/.pttbbs-profile /home/bbs/.pttbbs-profile
COPY --from=builder --chown=bbs:bbs --chmod=0755 /home/bbs/entrypoint.sh /home/bbs/entrypoint.sh

USER bbs
WORKDIR /home/bbs
EXPOSE 3000

HEALTHCHECK --interval=3s --timeout=5s --start-period=5s --retries=30 \
  CMD pgrep -x mbbsd >/dev/null && /home/bbs/bin/svc.ctl -bbshome /home/bbs ping-all >/dev/null 2>&1

ENTRYPOINT ["/home/bbs/entrypoint.sh"]
