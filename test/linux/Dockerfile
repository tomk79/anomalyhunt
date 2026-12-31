# Linux の画面（X11 と Wayland）でのテストに使う環境。test/linux/run.sh から使います
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl xz-utils git lsof procps psmisc dbus dbus-x11 dbus-user-session \
    xvfb openbox x11-utils x11-xserver-utils xauth xdotool xclip wl-clipboard \
    xwayland sway weston mutter foot \
    python3 python3-gi gir1.2-atspi-2.0 gir1.2-gtk-3.0 gir1.2-gtk-4.0 gir1.2-webkit2-4.1 at-spi2-core libgtk-3-0t64 libgtk-3-bin \
    fonts-noto-cjk libnss3 libgbm1 libasound2t64 libxss1 libxtst6 libdrm2 libnotify4 libsecret-1-0 xdg-utils xdg-user-dirs \
  && rm -rf /var/lib/apt/lists/*
RUN arch=$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/') \
  && curl -fsSL "https://nodejs.org/dist/v22.18.0/node-v22.18.0-linux-$arch.tar.xz" | tar -xJ -C /usr/local --strip-components=1
RUN useradd -m -s /bin/bash hunter && mkdir -p /work /modules && chown hunter /work /modules
# ファイルを選ぶダイアログは、別のプログラム（ポータル）が出す
RUN apt-get update && apt-get install -y --no-install-recommends xdg-desktop-portal xdg-desktop-portal-gtk && rm -rf /var/lib/apt/lists/* \
  && printf '[preferred]\ndefault=gtk\n' > /usr/share/xdg-desktop-portal/portals.conf
USER hunter
COPY --chown=hunter package.json package-lock.json /modules/
RUN cd /modules && npm ci --ignore-scripts && node node_modules/electron/install.js && npx playwright-core install chromium
WORKDIR /work
