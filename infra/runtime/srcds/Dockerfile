FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

LABEL org.opencontainers.image.title="VibeMod SRCDS M0" \
      org.opencontainers.image.description="Dependencies only; app 4020 is provisioned separately by explicit opt-in" \
      io.vibemod.owner="srcds-m0"

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl file python3 procps \
       libc6-i386 lib32gcc-s1 lib32stdc++6 libstdc++6 \
       libcurl4 libcurl3-gnutls libtinfo6 libncurses6 libsdl2-2.0-0 \
    && apt-get clean \
    && useradd --uid 10000 --create-home --home-dir /srv/vibemod/install/home steam \
    && mkdir -p /srv/vibemod/install/game/garrysmod/data /srv/vibemod/install/steamcmd \
    && chown -R 10000:10000 /srv/vibemod

COPY --chmod=0444 entrypoint.py /opt/vibemod/entrypoint.py
COPY --chmod=0444 server.cfg /opt/vibemod/server.cfg
RUN chmod 0555 /opt/vibemod
USER 10000:10000
RUN python3 /opt/vibemod/entrypoint.py --help > /dev/null
ENV HOME=/srv/vibemod/install/home LANG=C.UTF-8 LC_ALL=C.UTF-8
WORKDIR /srv/vibemod/install/game
ENTRYPOINT ["python3", "/opt/vibemod/entrypoint.py"]
CMD ["inspect"]
