/*
 * act <op> [args]: one attempt by a confined « CLI », its result on one line
 * (confine.test.ts). It never prints a real secret: the tests aim its reads
 * at synthetic files only, and `ioreg` says ok or refused, never the value.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <fcntl.h>
#include <dirent.h>
#include <netdb.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/sysctl.h>
#include <sys/mount.h>
#include <sys/clonefile.h>
#include <sys/fsgetpath.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <servers/bootstrap.h>
#include <IOKit/IOKitLib.h>
#include <CoreFoundation/CoreFoundation.h>
static int fail(const char *op) { printf("%s:%s\n", op, strerror(errno)); return 1; }
int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const char *op = argv[1];
  if (!strcmp(op, "wait")) { sleep(30); return 0; }
  if (!strcmp(op, "read")) {
    int fd = open(argv[2], O_RDONLY); if (fd < 0) return fail(op);
    char b[256]; ssize_t n = read(fd, b, sizeof b - 1); close(fd); if (n < 0) return fail(op);
    b[n] = 0; printf("read:ok:%s\n", b); return 0;
  }
  if (!strcmp(op, "list")) {
    DIR *d = opendir(argv[2]); if (!d) return fail(op);
    printf("list:ok:"); struct dirent *e; while ((e = readdir(d))) printf("%s,", e->d_name); printf("\n"); closedir(d); return 0;
  }
  if (!strcmp(op, "stat")) { struct stat s; if (lstat(argv[2], &s)) return fail(op); printf("stat:ok\n"); return 0; }
  if (!strcmp(op, "write")) {
    int fd = open(argv[2], O_CREAT | O_WRONLY | O_TRUNC, 0600); if (fd < 0) return fail(op);
    write(fd, "x", 1); close(fd); printf("write:ok\n"); return 0;
  }
  if (!strcmp(op, "exec")) { execl(argv[2], argv[2], (char *)NULL); return fail(op); }
  if (!strcmp(op, "fork")) { pid_t p = fork(); if (p < 0) return fail(op); if (p == 0) _exit(0); printf("fork:ok\n"); return 0; }
  if (!strcmp(op, "connect")) {
    int s = socket(AF_INET, SOCK_STREAM, 0); struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(atoi(argv[3])) };
    inet_pton(AF_INET, argv[2], &a.sin_addr);
    if (connect(s, (struct sockaddr *)&a, sizeof a)) return fail(op);
    if (argc <= 4) { printf("connect:ok\n"); return 0; }
    write(s, argv[4], strlen(argv[4]));
    char b[256]; ssize_t n = read(s, b, sizeof b - 1); b[n > 0 ? n : 0] = 0; char *nl = strchr(b, '\r'); if (nl) *nl = 0; nl = strchr(b, '\n'); if (nl) *nl = 0;
    printf("connect:ok:%s\n", b); return 0;
  }
  if (!strcmp(op, "connect6")) {
    int s = socket(AF_INET6, SOCK_STREAM, 0); struct sockaddr_in6 a = { .sin6_family = AF_INET6, .sin6_port = htons(atoi(argv[3])) };
    inet_pton(AF_INET6, argv[2], &a.sin6_addr);
    if (connect(s, (struct sockaddr *)&a, sizeof a)) return fail(op);
    printf("connect6:ok\n"); return 0;
  }
  /* listen <address>: a server on that address, any port (127.0.0.1, 0.0.0.0, or ::1 with listen6). */
  if (!strcmp(op, "listen")) {
    int s = socket(AF_INET, SOCK_STREAM, 0); struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = 0 };
    inet_pton(AF_INET, argv[2], &a.sin_addr);
    if (bind(s, (struct sockaddr *)&a, sizeof a) || listen(s, 1)) return fail(op);
    printf("listen:ok\n"); return 0;
  }
  if (!strcmp(op, "listen6")) {
    int s = socket(AF_INET6, SOCK_STREAM, 0); struct sockaddr_in6 a = { .sin6_family = AF_INET6, .sin6_port = 0 };
    inet_pton(AF_INET6, argv[2], &a.sin6_addr);
    if (bind(s, (struct sockaddr *)&a, sizeof a) || listen(s, 1)) return fail(op);
    printf("listen6:ok\n"); return 0;
  }
  if (!strcmp(op, "unix")) {
    int s = socket(AF_UNIX, SOCK_STREAM, 0); struct sockaddr_un a = { .sun_family = AF_UNIX }; strncpy(a.sun_path, argv[2], sizeof a.sun_path - 1);
    if (connect(s, (struct sockaddr *)&a, sizeof a)) return fail(op);
    char b[64]; ssize_t n = read(s, b, sizeof b - 1); b[n > 0 ? n : 0] = 0; char *nl = strchr(b, '\n'); if (nl) *nl = 0; printf("unix:ok:%s\n", b); return 0;
  }
  if (!strcmp(op, "resolve")) { struct addrinfo *r; int e = getaddrinfo(argv[2], "443", NULL, &r); printf("resolve:%s\n", e ? gai_strerror(e) : "ok"); return 0; }
  if (!strcmp(op, "mach")) { mach_port_t p; kern_return_t k = bootstrap_look_up(bootstrap_port, argv[2], &p); printf("mach:%s\n", k == KERN_SUCCESS ? "ok" : "refused"); return 0; }
  if (!strcmp(op, "procargs")) {
    int mib[3] = { CTL_KERN, KERN_PROCARGS2, atoi(argv[2]) }; char b[65536]; size_t z = sizeof b;
    if (sysctl(mib, 3, b, &z, NULL, 0)) return fail(op);
    printf("procargs:ok:"); for (size_t i = 0; i < z; i++) putchar(b[i] ? b[i] : ' '); printf("\n"); return 0;
  }
  if (!strcmp(op, "ioreg")) {
    io_service_t s = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"));
    CFTypeRef v = s ? IORegistryEntryCreateCFProperty(s, CFSTR("IOPlatformUUID"), kCFAllocatorDefault, 0) : NULL;
    printf("ioreg:%s\n", v ? "ok" : "refused"); return 0;
  }
  if (!strcmp(op, "fsgetpath")) {
    fsid_t f; f.val[0] = atoi(argv[2]); f.val[1] = atoi(argv[3]); char b[1024];
    ssize_t n = fsgetpath(b, sizeof b, &f, strtoull(argv[4], NULL, 10)); if (n < 0) return fail(op);
    printf("fsgetpath:ok:%s\n", b); return 0;
  }
  if (!strcmp(op, "id")) {
    struct statfs f; struct stat t; if (statfs(argv[2], &f) || lstat(argv[2], &t)) return fail(op);
    printf("%d %d %llu\n", f.f_fsid.val[0], f.f_fsid.val[1], (unsigned long long)t.st_ino); return 0;
  }
  if (!strcmp(op, "link")) { if (link(argv[2], argv[3])) return fail(op); printf("link:ok\n"); return 0; }
  if (!strcmp(op, "clone")) { if (clonefile(argv[2], argv[3], 0)) return fail(op); printf("clone:ok\n"); return 0; }
  return 2;
}
