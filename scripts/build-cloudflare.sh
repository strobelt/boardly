#!/usr/bin/env bash
# Build used by Cloudflare Workers Builds.
#
# The Workers Builds image has no JDK, and shadow-cljs needs a JVM, so fall
# back to a portable Temurin runtime when `java` is not already available.
# Locally (or on CI runners with a JDK) this simply uses the installed Java.
set -euo pipefail

if ! command -v java >/dev/null 2>&1; then
  jre_dir="${TMPDIR:-/tmp}/boardle-jre"
  echo "No Java found; installing Temurin 21 JRE into ${jre_dir}"
  curl -fsSL \
    "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse" \
    -o "${jre_dir}.tar.gz"
  mkdir -p "${jre_dir}"
  tar -xzf "${jre_dir}.tar.gz" -C "${jre_dir}" --strip-components=1
  rm -f "${jre_dir}.tar.gz"
  export JAVA_HOME="${jre_dir}"
  export PATH="${JAVA_HOME}/bin:${PATH}"
fi

java -version
npx shadow-cljs release app
