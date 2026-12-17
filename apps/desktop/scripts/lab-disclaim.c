// A lab's Electron, responsible for itself. A lab started by launchd (through
// Localify) would have macOS credit its microphone, Accessibility and Input
// Monitoring to the job's first process, a command-line tool that can neither
// ask nor be granted: the microphone then gives silence and no prompt shows.
// electron-vite starts this in Electron's place (ELECTRON_EXEC_PATH); it
// spawns Electron with the responsibility disclaimed, so macOS asks for
// « Electron », passes signals on, and exits with it.
//
//   cc -O2 -o lab-disclaim lab-disclaim.c
//   SONDINE_LAB_ELECTRON=/path/to/Electron lab-disclaim [electron args…]
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim);

static pid_t child = 0;

static void forward(int signal) {
  if (child > 0) kill(child, signal);
}

int main(int argc, char **argv) {
  (void)argc;
  const char *electron = getenv("SONDINE_LAB_ELECTRON");
  if (electron == NULL) {
    fprintf(stderr, "lab-disclaim: SONDINE_LAB_ELECTRON is not set\n");
    return 2;
  }
  posix_spawnattr_t attrs;
  posix_spawnattr_init(&attrs);
  responsibility_spawnattrs_setdisclaim(&attrs, 1);
  argv[0] = (char *)electron;
  int failed = posix_spawn(&child, electron, NULL, &attrs, argv, environ);
  posix_spawnattr_destroy(&attrs);
  if (failed != 0) {
    fprintf(stderr, "lab-disclaim: cannot start %s (%d)\n", electron, failed);
    return 1;
  }
  signal(SIGTERM, forward);
  signal(SIGINT, forward);
  signal(SIGHUP, forward);
  int status = 0;
  while (waitpid(child, &status, 0) < 0) {
  }
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return WEXITSTATUS(status);
}
