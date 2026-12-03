FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
RUN apt-get update && apt-get install -y --no-install-recommends cmake g++ make && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY .runtime/whisper.cpp/ ./
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF \
    && cmake --build build --target whisper-cli -j 2

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS engine
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY --from=build /build/build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY .runtime/whisper.cpp/LICENSE /usr/share/doc/whisper.cpp/LICENSE
COPY .runtime/models/ggml-base.bin /models/ggml-base.bin
COPY LICENSE NOTICE.md THIRD_PARTY_NOTICES.md /usr/share/doc/voxtux/
COPY LICENSES/ /usr/share/doc/voxtux/licenses/
RUN chmod 755 /models && chmod 644 /models/ggml-base.bin
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/whisper-cli"]
CMD ["--help"]

FROM engine AS tests
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
USER 65534:65534
WORKDIR /app
COPY src/*.cjs src/alt-shortcut.py src/
COPY tests/ tests/
COPY scripts/install-desktop.cjs scripts/
COPY .runtime/whisper.cpp/samples/jfk.wav /samples/jfk.wav
ENV WHISPER_ENGINE=/usr/local/bin/whisper-cli WHISPER_MODEL=/models/ggml-base.bin WHISPER_SAMPLE=/samples/jfk.wav
ENTRYPOINT ["sh", "-c", "node --test tests/core.test.cjs tests/desktop.test.cjs tests/worker.test.cjs tests/shortcuts.test.cjs tests/install.test.cjs tests/integration.test.cjs && python3 -B tests/test_shortcut.py"]
