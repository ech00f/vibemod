# syntax=docker/dockerfile:1
FROM ubuntu:24.04 AS probe-build
ARG DEBIAN_FRONTEND=noninteractive
RUN dpkg --add-architecture i386 \
 && apt-get update \
 && apt-get install -y --no-install-recommends gcc gcc-multilib libc6-dev-i386 \
      libegl1-mesa-dev libgles2-mesa-dev libgbm-dev libgl-dev libx11-dev \
      libegl1-mesa-dev:i386 libgles2-mesa-dev:i386 libgbm-dev:i386 \
 && rm -rf /var/lib/apt/lists/*
COPY gpu-probe.c /tmp/gpu-probe.c
RUN cc -O2 -Wall -Wextra -Werror /tmp/gpu-probe.c -o /gpu-probe64 -lEGL -lGLESv2 -lgbm \
 && cc -m32 -O2 -Wall -Wextra -Werror /tmp/gpu-probe.c -o /gpu-probe32 -lEGL -lGLESv2 -lgbm

FROM ubuntu:24.04 AS prerequisites
ARG DEBIAN_FRONTEND=noninteractive
LABEL io.vibemod.managed="true" io.vibemod.scope="native-client-m0" \
      io.vibemod.runtime-role="client" io.vibemod.steam-launcher="false"
RUN dpkg --add-architecture i386 \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl python3 file \
      dbus-x11 xauth x11-utils xwayland weston openbox mesa-utils \
      fonts-dejavu-core xdg-utils libnss3 libnm0 libudev1 \
      libc6:amd64 libc6:i386 libgcc-s1:amd64 libgcc-s1:i386 \
      libstdc++6:amd64 libstdc++6:i386 libgl1:amd64 libgl1:i386 \
      libgl1-mesa-dri:amd64 libgl1-mesa-dri:i386 libegl1:amd64 libegl1:i386 \
      libgles2:amd64 libgles2:i386 libgbm1:amd64 libgbm1:i386 \
      mesa-vulkan-drivers:amd64 mesa-vulkan-drivers:i386 \
      libvulkan1:amd64 libvulkan1:i386 libdrm-amdgpu1:amd64 libdrm-amdgpu1:i386 \
      libx11-6:amd64 libx11-6:i386 libxext6:amd64 libxext6:i386 \
      libxrandr2:amd64 libxrandr2:i386 libxrender1:amd64 libxrender1:i386 \
      libxi6:amd64 libxi6:i386 libxfixes3:amd64 libxfixes3:i386 \
      libxcursor1:amd64 libxcursor1:i386 libxinerama1:amd64 libxinerama1:i386 \
      libxss1:amd64 libxss1:i386 libxtst6:amd64 libxtst6:i386 \
      libasound2t64:amd64 libasound2t64:i386 libpulse0:amd64 libpulse0:i386 \
      libfreetype6:amd64 libfreetype6:i386 libfontconfig1:amd64 libfontconfig1:i386 \
      libbz2-1.0:i386 libzstd1:i386 libcurl4t64:i386 libtinfo6:i386 zlib1g:i386 \
 && rm -rf /var/lib/apt/lists/* \
 && userdel -r ubuntu \
 && groupadd --gid 1000 vibemod \
 && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash vibemod \
 && chmod 0700 /home/vibemod \
 && printf 'native-client-m0:v1\n' > /home/vibemod/.vibemod-client-owned \
 && chown 1000:1000 /home/vibemod/.vibemod-client-owned \
 && mkdir -p /usr/local/share/vibemod /run/vibemod-host
COPY --from=probe-build /gpu-probe64 /gpu-probe32 /usr/local/bin/
COPY --chmod=0644 entrypoint.py import_native.py /opt/vibemod/
RUN chmod 0755 /opt /opt/vibemod \
 && chmod 0644 /opt/vibemod/entrypoint.py /opt/vibemod/import_native.py
ENV HOME=/home/vibemod XDG_RUNTIME_DIR=/run/user/1000 \
    XDG_CACHE_HOME=/tmp/cache MESA_SHADER_CACHE_DIR=/tmp/mesa-cache \
    PYTHONDONTWRITEBYTECODE=1
USER 1000:1000
WORKDIR /home/vibemod
ENTRYPOINT ["python3", "/opt/vibemod/entrypoint.py"]
CMD ["identity"]

# This explicitly selected stage downloads only Valve's launcher, never a game or session.
FROM prerequisites AS steam-bootstrap
ARG STEAM_DEB_URL=https://repo.steampowered.com/steam/archive/stable/steam_latest.deb
USER root
RUN curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 \
      --max-time 120 --retry 2 "$STEAM_DEB_URL" -o /tmp/steam.deb \
 && test "$(dpkg-deb -f /tmp/steam.deb Package)" = steam-launcher \
 && sha256sum /tmp/steam.deb | cut -d ' ' -f 1 > /usr/local/share/vibemod/steam-package.sha256 \
 && dpkg-deb -f /tmp/steam.deb Package Version Architecture > /usr/local/share/vibemod/steam-package.identity \
 && dpkg --unpack /tmp/steam.deb \
 && rm /tmp/steam.deb
LABEL io.vibemod.steam-launcher="true"
USER 1000:1000
