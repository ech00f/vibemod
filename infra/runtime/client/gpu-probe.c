#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>
#include <gbm.h>
#include <fcntl.h>
#include <unistd.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <ctype.h>

static int failed(const char *message) {
    fprintf(stderr, "probe_error=%s egl_error=0x%x\n", message, eglGetError());
    return 1;
}

int main(void) {
    int fd = open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
    if (fd < 0) return failed("render_node_open");
    struct gbm_device *gbm = gbm_create_device(fd);
    if (!gbm) { close(fd); return failed("gbm_create_device"); }
    PFNEGLGETPLATFORMDISPLAYEXTPROC get_display =
        (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
    EGLDisplay display = get_display ? get_display(EGL_PLATFORM_GBM_KHR, gbm, NULL) : EGL_NO_DISPLAY;
    EGLint major = 0, minor = 0;
    if (display == EGL_NO_DISPLAY || !eglInitialize(display, &major, &minor)) return failed("egl_initialize_gbm");
    if (!eglBindAPI(EGL_OPENGL_ES_API)) return failed("egl_bind_es");
    const EGLint attributes[] = {
        EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
        EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE
    };
    EGLConfig config;
    EGLint count = 0;
    if (!eglChooseConfig(display, attributes, &config, 1, &count) || count < 1) return failed("egl_choose_config");
    const EGLint context_attributes[] = { EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE };
    EGLContext context = eglCreateContext(display, config, EGL_NO_CONTEXT, context_attributes);
    if (context == EGL_NO_CONTEXT || !eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, context))
        return failed("egl_surfaceless_context");
    const char *renderer = (const char *)glGetString(GL_RENDERER);
    const char *vendor = (const char *)glGetString(GL_VENDOR);
    const char *version = (const char *)glGetString(GL_VERSION);
    if (!renderer || !vendor || !version) return failed("gl_identity");
    char lower[1024];
    size_t len = strlen(renderer);
    if (len >= sizeof(lower)) return failed("renderer_too_long");
    for (size_t i = 0; i <= len; ++i) lower[i] = (char)tolower((unsigned char)renderer[i]);
    int software = strstr(lower, "llvmpipe") || strstr(lower, "softpipe") ||
                   strstr(lower, "swrast") || strstr(lower, "lavapipe") || strstr(lower, "software");
    printf("bits=%zu\negl=%d.%d\nvendor=%s\nrenderer=%s\nversion=%s\nhardware=%s\n",
           sizeof(void *) * 8, major, minor, vendor, renderer, version, software ? "false" : "true");
    GLuint texture = 0, framebuffer = 0;
    glGenTextures(1, &texture);
    glBindTexture(GL_TEXTURE_2D, texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 64, 64, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glGenFramebuffers(1, &framebuffer);
    glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return failed("framebuffer");
    glViewport(0, 0, 64, 64);
    glDisable(GL_DITHER);
    glEnable(GL_SCISSOR_TEST);
    const float colors[4][4] = { {1, 0, 0, 1}, {0, 1, 0, 1}, {0, 0, 1, 1}, {1, 1, 1, 1} };
    for (int quadrant = 0; quadrant < 4; ++quadrant) {
        glScissor((quadrant % 2) * 32, (quadrant / 2) * 32, 32, 32);
        glClearColor(colors[quadrant][0], colors[quadrant][1], colors[quadrant][2], 1);
        glClear(GL_COLOR_BUFFER_BIT);
    }
    unsigned char pixels[64 * 64 * 4];
    glReadPixels(0, 0, 64, 64, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
    if (glGetError() != GL_NO_ERROR) return failed("gl_read_pixels");
    uint64_t checksum = UINT64_C(14695981039346656037);
    unsigned int matched = 0;
    for (int y = 0; y < 64; ++y) {
        for (int x = 0; x < 64; ++x) {
            int quadrant = (y / 32) * 2 + (x / 32);
            int offset = (y * 64 + x) * 4;
            int match = 1;
            for (int channel = 0; channel < 4; ++channel) {
                unsigned char value = pixels[offset + channel];
                if (value != (unsigned char)(colors[quadrant][channel] * 255)) match = 0;
                checksum ^= value;
                checksum *= UINT64_C(1099511628211);
            }
            matched += match;
        }
    }
    printf("frame=64x64 RGBA8 quadrants\nmatched_pixels=%u/4096\nfnv1a64=%016" PRIx64 "\n", matched, checksum);
    glDeleteFramebuffers(1, &framebuffer);
    glDeleteTextures(1, &texture);
    eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    eglDestroyContext(display, context);
    eglTerminate(display);
    gbm_device_destroy(gbm);
    close(fd);
    return software ? 3 : (matched == 4096 ? 0 : 2);
}
