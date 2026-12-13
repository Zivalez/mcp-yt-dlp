#!/bin/sh
# Keep Debian source identity, security updates and installed dependency metadata.
set -eu
export DEBIAN_FRONTEND=noninteractive
sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources
apt-get update
apt-get install -y --no-install-recommends build-essential dpkg-dev pkg-config nasm \
    libx264-dev libmp3lame-dev libopus-dev libvorbis-dev libvpx-dev libdav1d-dev \
    libwebp-dev libgnutls28-dev zlib1g-dev liblzma-dev libbz2-dev
version=$(apt-cache policy ffmpeg | awk '/Candidate:/ {print $2}')
mkdir /out /build
cd /build
apt-get source "ffmpeg=$version"
cd ffmpeg-*/
export DEB_BUILD_MAINT_OPTIONS=hardening=+all
./configure --prefix=/usr --disable-doc --disable-debug --disable-ffplay \
    --disable-autodetect --disable-libxml2 --disable-librist \
    --enable-gpl --enable-libx264 --enable-libmp3lame --enable-libopus \
    --enable-libvorbis --enable-libvpx --enable-libdav1d --enable-libwebp \
    --enable-gnutls --enable-zlib --enable-lzma --enable-bzlib \
    --extra-cflags="$(dpkg-buildflags --get CFLAGS) $(dpkg-buildflags --get CPPFLAGS)" \
    --extra-ldflags="$(dpkg-buildflags --get LDFLAGS)"
make -j4 ffmpeg ffprobe
mkdir -p pkg/DEBIAN pkg/usr/bin pkg/usr/share/doc/mcp-ffmpeg
install -m 755 ffmpeg ffprobe pkg/usr/bin/
cp debian/copyright COPYING.GPLv2 pkg/usr/share/doc/mcp-ffmpeg/
deps=$(dpkg-shlibdeps -O -e./ffmpeg -e./ffprobe | sed -n 's/^shlibs:Depends=//p')
test -n "$deps"
cat > pkg/DEBIAN/control <<EOF
Package: mcp-ffmpeg
Source: ffmpeg ($version)
Version: $version
Architecture: $(dpkg --print-architecture)
Maintainer: mcp-yt-dlp maintainers <maintainers@example.invalid>
Depends: $deps
Conflicts: ffmpeg
Description: Headless FFmpeg and ffprobe built from Debian sources for mcp-yt-dlp
EOF
dpkg-deb --build --root-owner-group pkg /out/media.deb
