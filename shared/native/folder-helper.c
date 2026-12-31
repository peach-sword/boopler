// Boopler's macOS folder helper. The companion starts it once per workspace and
// asks it, over a fixed binary protocol on standard input and output, for file
// operations relative to directory handles it holds open. It runs no command,
// takes no path but the selected root's, and refuses any name that isn't one
// plain path component. See shared/workspace-macos.ts for the other side.
#ifndef __APPLE__
#error "The folder helper is for macOS; Linux uses /proc/self/fd in shared/workspace.ts"
#endif

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/param.h>
#include <sys/stat.h>
#include <unistd.h>

#define PROTOCOL "butler-folder-helper 1"
#define MAX_FRAME (1024 * 1024)
#define MAX_HANDLES 256
#define MAX_NAME 1024
#define MAX_NAMES 65536
#define MAX_CONTENT (512 * 1024)

enum {
  OP_HELLO = 0,
  OP_OPEN_ROOT = 1,
  OP_OPEN_DIR = 2,
  OP_CLOSE = 3,
  OP_FSTAT = 4,
  OP_GETPATH = 5,
  OP_NAMES = 6,
  OP_LSTAT = 7,
  OP_READ = 8,
  OP_CREATE = 9,
  OP_RENAME = 10,
  OP_LINK = 11,
  OP_UNLINK = 12,
};

static int handles[MAX_HANDLES];

typedef struct {
  const uint8_t *data;
  size_t length;
  size_t offset;
  int bad;
} Reader;

typedef struct {
  uint8_t *data;
  size_t length;
  size_t capacity;
  int bad;
} Writer;

static uint32_t take_u32(Reader *r) {
  if (r->bad || r->length - r->offset < 4) {
    r->bad = 1;
    return 0;
  }
  const uint8_t *p = r->data + r->offset;
  r->offset += 4;
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint8_t take_u8(Reader *r) {
  if (r->bad || r->length - r->offset < 1) {
    r->bad = 1;
    return 0;
  }
  return r->data[r->offset++];
}

// Copies a length-prefixed byte string into a fresh NUL-terminated buffer.
static char *take_bytes(Reader *r, uint32_t max, uint32_t *size) {
  uint32_t length = take_u32(r);
  if (r->bad || length > max || r->length - r->offset < length) {
    r->bad = 1;
    return NULL;
  }
  char *copy = malloc((size_t)length + 1);
  if (!copy) {
    r->bad = 1;
    return NULL;
  }
  memcpy(copy, r->data + r->offset, length);
  copy[length] = 0;
  r->offset += length;
  if (size) *size = length;
  return copy;
}

static void put(Writer *w, const void *bytes, size_t length) {
  if (w->bad || length == 0) return;
  if (w->capacity - w->length < length) {
    size_t capacity = w->capacity ? w->capacity : 256;
    while (capacity - w->length < length) capacity *= 2;
    uint8_t *grown = realloc(w->data, capacity);
    if (!grown) {
      w->bad = 1;
      return;
    }
    w->data = grown;
    w->capacity = capacity;
  }
  memcpy(w->data + w->length, bytes, length);
  w->length += length;
}

static void put_u8(Writer *w, uint8_t value) { put(w, &value, 1); }

static void put_u32(Writer *w, uint32_t value) {
  uint8_t bytes[4] = {value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >> 24};
  put(w, bytes, 4);
}

static void put_i64(Writer *w, int64_t value) {
  uint64_t v = (uint64_t)value;
  uint8_t bytes[8];
  for (int i = 0; i < 8; i++) bytes[i] = (v >> (8 * i)) & 0xff;
  put(w, bytes, 8);
}

static void put_bytes(Writer *w, const void *bytes, uint32_t length) {
  put_u32(w, length);
  put(w, bytes, length);
}

static void put_stat(Writer *w, const struct stat *st) {
  put_i64(w, (int64_t)st->st_dev);
  put_i64(w, (int64_t)st->st_ino);
  put_u32(w, (uint32_t)st->st_mode);
  put_u32(w, (uint32_t)st->st_nlink);
  put_i64(w, (int64_t)st->st_size);
  put_i64(w, (int64_t)st->st_mtimespec.tv_sec);
  put_i64(w, (int64_t)st->st_mtimespec.tv_nsec);
  put_i64(w, (int64_t)st->st_ctimespec.tv_sec);
  put_i64(w, (int64_t)st->st_ctimespec.tv_nsec);
}

// One plain path component: no separator, NUL, "." or "..".
static int plain_name(const char *name, uint32_t size) {
  return size > 0 && size <= MAX_NAME && !memchr(name, '/', size) && !memchr(name, 0, size) &&
         strcmp(name, ".") != 0 && strcmp(name, "..") != 0;
}

static int handle_fd(uint32_t handle) {
  if (handle >= MAX_HANDLES || handles[handle] < 0) return -1;
  return handles[handle];
}

static int keep_handle(int fd, uint32_t *handle) {
  for (uint32_t i = 0; i < MAX_HANDLES; i++)
    if (handles[i] < 0) {
      handles[i] = fd;
      *handle = i;
      return 0;
    }
  return EMFILE;
}

typedef struct {
  uint32_t length;
  attrreference_t name;
  char text[MAXPATHLEN * 3 + 1];
} __attribute__((packed)) NameBuffer;

static int same_name(const NameBuffer *found, const char *name) {
  const char *stored = ((const char *)&found->name) + found->name.attr_dataoffset;
  size_t stored_length = found->name.attr_length ? found->name.attr_length - 1 : 0;
  return stored_length == strlen(name) && memcmp(stored, name, stored_length) == 0;
}

// APFS and HFS+ usually match names regardless of case and Unicode form. The
// boundary treats a name only as the entry it names when the stored name has
// exactly the same bytes, as on Linux; otherwise the entry counts as missing.
static int entry_exact(int dir, const char *name) {
  struct attrlist request = {.bitmapcount = ATTR_BIT_MAP_COUNT, .commonattr = ATTR_CMN_NAME};
  NameBuffer found;
  if (getattrlistat(dir, name, &request, &found, sizeof found, FSOPT_NOFOLLOW) != 0) return errno;
  return same_name(&found, name) ? 0 : ENOENT;
}

static int handle_exact(int fd, const char *name) {
  struct attrlist request = {.bitmapcount = ATTR_BIT_MAP_COUNT, .commonattr = ATTR_CMN_NAME};
  NameBuffer found;
  if (fgetattrlist(fd, &request, &found, sizeof found, 0) != 0) return errno;
  return same_name(&found, name) ? 0 : ENOENT;
}

// A destination that already exists under another case or Unicode form would
// be replaced by its twin's name; refuse it like an existing entry.
static int destination_free_or_exact(int dir, const char *name) {
  int found = entry_exact(dir, name);
  if (found == ENOENT) {
    struct stat st;
    if (fstatat(dir, name, &st, AT_SYMLINK_NOFOLLOW) == 0) return EEXIST;
    return errno == ENOENT ? 0 : errno;
  }
  return found;
}

static int open_dir_at(int dir, const char *name, uint32_t *handle, struct stat *st) {
  int fd = openat(dir, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return errno;
  int problem = handle_exact(fd, name);
  if (!problem && fstat(fd, st) != 0) problem = errno;
  if (!problem) problem = keep_handle(fd, handle);
  if (problem) close(fd);
  return problem;
}

static int list_names(int dir, Writer *w) {
  int copy = dup(dir);
  if (copy < 0) return errno;
  DIR *stream = fdopendir(copy);
  if (!stream) {
    int problem = errno;
    close(copy);
    return problem;
  }
  rewinddir(stream);
  Writer names = {0};
  uint32_t count = 0;
  int problem = 0;
  for (;;) {
    errno = 0;
    struct dirent *entry = readdir(stream);
    if (!entry) {
      problem = errno;
      break;
    }
    if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
    if (++count > MAX_NAMES) {
      problem = E2BIG;
      break;
    }
    put_bytes(&names, entry->d_name, (uint32_t)strlen(entry->d_name));
  }
  closedir(stream);
  if (!problem && names.bad) problem = ENOMEM;
  if (!problem) {
    put_u32(w, count);
    put(w, names.data, names.length);
  }
  free(names.data);
  return problem;
}

static int read_file_at(int dir, const char *name, uint32_t max, Writer *w) {
  int fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) return errno;
  struct stat st;
  int problem = handle_exact(fd, name);
  if (!problem && fstat(fd, &st) != 0) problem = errno;
  int regular = !problem && S_ISREG(st.st_mode);
  char *buffer = regular ? malloc(max ? max : 1) : NULL;
  if (regular && !buffer) problem = ENOMEM;
  if (!regular) max = 0;
  size_t total = 0;
  while (!problem && total < max) {
    ssize_t got = pread(fd, buffer + total, max - total, (off_t)total);
    if (got < 0) {
      if (errno == EINTR) continue;
      problem = errno;
    } else if (got == 0) {
      break;
    } else {
      total += (size_t)got;
    }
  }
  close(fd);
  if (!problem) {
    put_stat(w, &st);
    put_u8(w, (uint8_t)regular);
    put_bytes(w, buffer, (uint32_t)total);
  }
  free(buffer);
  return problem;
}

static int create_at(int dir, const char *name, uint32_t mode, const char *content, uint32_t size) {
  int fd = openat(dir, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return errno;
  int problem = 0;
  size_t total = 0;
  while (!problem && total < size) {
    ssize_t wrote = write(fd, content + total, size - total);
    if (wrote < 0) {
      if (errno != EINTR) problem = errno;
    } else {
      total += (size_t)wrote;
    }
  }
  if (!problem && mode != UINT32_MAX && fchmod(fd, (mode_t)(mode & 0777)) != 0) problem = errno;
  if (!problem && fcntl(fd, F_FULLFSYNC) != 0 && fsync(fd) != 0) problem = errno;
  if (close(fd) != 0 && !problem) problem = errno;
  return problem;
}

static void answer(Writer *w, int problem) {
  Writer frame = {0};
  if (problem || w->bad) {
    put_u32(&frame, 5);
    put_u8(&frame, 1);
    put_u32(&frame, (uint32_t)(problem ? problem : ENOMEM));
  } else {
    put_u32(&frame, (uint32_t)(w->length + 1));
    put_u8(&frame, 0);
    put(&frame, w->data, w->length);
  }
  if (frame.bad) exit(3);
  size_t sent = 0;
  while (sent < frame.length) {
    ssize_t wrote = write(STDOUT_FILENO, frame.data + sent, frame.length - sent);
    if (wrote < 0) {
      if (errno == EINTR) continue;
      exit(3);
    }
    sent += (size_t)wrote;
  }
  free(frame.data);
}

static int read_exact(uint8_t *buffer, size_t length) {
  size_t got = 0;
  while (got < length) {
    ssize_t n = read(STDIN_FILENO, buffer + got, length - got);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return -1;
    got += (size_t)n;
  }
  return 0;
}

static int serve(Reader *r, Writer *w) {
  uint8_t op = take_u8(r);
  if (r->bad) return EINVAL;
  if (op == OP_HELLO) {
    put_bytes(w, PROTOCOL, (uint32_t)strlen(PROTOCOL));
    return 0;
  }
  if (op == OP_OPEN_ROOT) {
    uint32_t size = 0;
    char *path = take_bytes(r, PATH_MAX, &size);
    if (!path) return EINVAL;
    int problem = 0;
    if (path[0] != '/' || memchr(path, 0, size)) problem = EINVAL;
    int fd = -1;
    if (!problem) {
      fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
      if (fd < 0) problem = errno;
    }
    free(path);
    struct stat st;
    uint32_t handle = 0;
    if (!problem && fstat(fd, &st) != 0) problem = errno;
    if (!problem) problem = keep_handle(fd, &handle);
    if (problem) {
      if (fd >= 0) close(fd);
      return problem;
    }
    put_u32(w, handle);
    put_stat(w, &st);
    return 0;
  }

  uint32_t handle = take_u32(r);
  if (r->bad) return EINVAL;
  int dir = handle_fd(handle);
  if (dir < 0) return EBADF;

  if (op == OP_CLOSE) {
    close(dir);
    handles[handle] = -1;
    return 0;
  }
  if (op == OP_FSTAT) {
    struct stat st;
    if (fstat(dir, &st) != 0) return errno;
    put_stat(w, &st);
    return 0;
  }
  if (op == OP_GETPATH) {
    char path[MAXPATHLEN];
    if (fcntl(dir, F_GETPATH, path) != 0) return errno;
    put_bytes(w, path, (uint32_t)strlen(path));
    return 0;
  }
  if (op == OP_NAMES) return list_names(dir, w);

  uint32_t size = 0;
  char *name = take_bytes(r, MAX_NAME, &size);
  if (!name) return EINVAL;
  int problem = plain_name(name, size) ? 0 : EINVAL;

  if (!problem && op == OP_OPEN_DIR) {
    struct stat st;
    uint32_t opened = 0;
    problem = open_dir_at(dir, name, &opened, &st);
    if (!problem) {
      put_u32(w, opened);
      put_stat(w, &st);
    }
  } else if (!problem && op == OP_LSTAT) {
    struct stat st;
    problem = entry_exact(dir, name);
    if (!problem && fstatat(dir, name, &st, AT_SYMLINK_NOFOLLOW) != 0) problem = errno;
    if (!problem) put_stat(w, &st);
  } else if (!problem && op == OP_READ) {
    uint32_t max = take_u32(r);
    problem = r->bad || max > MAX_CONTENT ? EINVAL : read_file_at(dir, name, max, w);
  } else if (!problem && op == OP_CREATE) {
    uint32_t mode = take_u32(r);
    uint32_t length = 0;
    char *content = take_bytes(r, MAX_CONTENT, &length);
    problem = content ? create_at(dir, name, mode, content, length) : EINVAL;
    free(content);
  } else if (!problem && op == OP_UNLINK) {
    problem = entry_exact(dir, name);
    if (!problem && unlinkat(dir, name, 0) != 0) problem = errno;
  } else if (!problem && (op == OP_RENAME || op == OP_LINK)) {
    uint32_t to_handle = take_u32(r);
    uint32_t to_size = 0;
    char *to_name = r->bad ? NULL : take_bytes(r, MAX_NAME, &to_size);
    int to_dir = handle_fd(to_handle);
    if (!to_name || !plain_name(to_name, to_size)) problem = EINVAL;
    else if (to_dir < 0) problem = EBADF;
    if (!problem) problem = entry_exact(dir, name);
    if (!problem && op == OP_RENAME) problem = destination_free_or_exact(to_dir, to_name);
    if (!problem && op == OP_RENAME && renameat(dir, name, to_dir, to_name) != 0) problem = errno;
    if (!problem && op == OP_LINK && linkat(dir, name, to_dir, to_name, 0) != 0) problem = errno;
    free(to_name);
  } else if (!problem) {
    problem = ENOSYS;
  }
  free(name);
  if (!problem && r->offset != r->length) problem = EINVAL;
  return problem;
}

int main(int argc, char **argv) {
  (void)argv;
  if (argc != 1) {
    fputs("butler-folder-helper takes no arguments; the Boopler companion starts it\n", stderr);
    return 2;
  }
  signal(SIGPIPE, SIG_IGN);
  for (int i = 0; i < MAX_HANDLES; i++) handles[i] = -1;
  for (;;) {
    uint8_t header[4];
    if (read_exact(header, 4) != 0) return 0;
    uint32_t length = (uint32_t)header[0] | ((uint32_t)header[1] << 8) |
                      ((uint32_t)header[2] << 16) | ((uint32_t)header[3] << 24);
    if (length == 0 || length > MAX_FRAME) return 4;
    uint8_t *body = malloc(length);
    if (!body || read_exact(body, length) != 0) return 4;
    Reader r = {.data = body, .length = length};
    Writer w = {0};
    int problem = serve(&r, &w);
    answer(&w, problem);
    free(w.data);
    free(body);
  }
}
