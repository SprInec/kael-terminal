// Linux fast path for usage.py. Each task borrows its parent's directory
// descriptor until the taskgroup joins. Only immediate children are emitted.
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <omp.h>
#include <search.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static dev_t device;
static atomic_int incomplete;
static void *links;

static int compare_inode(const void *a, const void *b) {
    ino_t x = *(const ino_t *)a, y = *(const ino_t *)b;
    return (x > y) - (x < y);
}

// Only multiply linked files need to enter the shared set.
static int duplicate(ino_t inode) {
    ino_t *key = malloc(sizeof *key);
    if (!key) exit(2);
    *key = inode;
    ino_t **found;
    #pragma omp critical(links)
    found = tsearch(key, &links, compare_inode);
    if (!found) exit(2);
    if (*found == key) return 0;
    free(key);
    return 1;
}

struct ancestor {
    ino_t inode;
    const struct ancestor *parent;
};

static void emit(const char *name, uint64_t bytes, const struct stat *s) {
    // NUL terminator, fixed number of numeric fields before the raw name.
    printf("%" PRIu64 "\t%ju\t%ju\t%jd\t%ld\t%u\t%jd\t%s%c", bytes,
           (uintmax_t)s->st_dev, (uintmax_t)s->st_ino, (intmax_t)s->st_ctime,
           s->st_ctim.tv_nsec, (unsigned)s->st_mode, (intmax_t)s->st_mtime, name, 0);
}

static uint64_t walk(int parent, const char *name, const struct stat *info,
                     const struct ancestor *chain, unsigned depth) {
    uint64_t total = (uint64_t)info->st_blocks * 512;
    // Bound stack and directory buffer use on pathological trees.
    if (depth > 1024) {
        incomplete = 1;
        return total;
    }
    uint64_t subtotals = 0;
    for (const struct ancestor *a = chain; a; a = a->parent) {
        if (a->inode == info->st_ino) {
            incomplete = 1;
            return 0;
        }
    }
    struct ancestor here = {info->st_ino, chain};
    int fd = openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    struct stat actual;
    DIR *dir;
    if (fd < 0 || fstat(fd, &actual) || actual.st_dev != device ||
        actual.st_ino != info->st_ino || !(dir = fdopendir(fd))) {
        if (fd >= 0) close(fd);
        incomplete = 1;
        return total;
    }
    #pragma omp taskgroup
    {
        for (;;) {
            errno = 0;
            struct dirent *entry = readdir(dir);
            if (!entry) {
                if (errno) incomplete = 1;
                break;
            }
            const char *child = entry->d_name;
            if (!strcmp(child, ".") || !strcmp(child, "..")) continue;
            struct stat s;
            if (fstatat(fd, child, &s, AT_SYMLINK_NOFOLLOW | AT_NO_AUTOMOUNT)) {
                incomplete = 1;
                continue;
            }
            if (s.st_dev != device) continue;
            uint64_t size;
            if (S_ISDIR(s.st_mode)) {
                // Split even a single large top-level directory. Deeper
                // recursion stays local to avoid creating tiny tasks.
                if (depth < 5) {
                    char *copy = strdup(child);
                    if (!copy) exit(2);
                    #pragma omp task firstprivate(copy, fd, s, depth) shared(subtotals, here)
                    {
                        uint64_t subtotal = walk(fd, copy, &s, &here, depth + 1);
                        #pragma omp atomic update
                        subtotals += subtotal;
                        if (!depth) {
                            emit(copy, subtotal, &s);
                            fflush(stdout);
                        }
                        free(copy);
                    }
                    continue;
                }
                size = walk(fd, child, &s, &here, depth + 1);
            } else {
                if (s.st_nlink > 1 && duplicate(s.st_ino)) continue;
                size = (uint64_t)s.st_blocks * 512;
            }
            if (!depth) emit(child, size, &s);
            else total += size;
        }
    }
    closedir(dir);
    return total + subtotals;
}

int main(int argc, char **argv) {
    struct stat root;
    if (argc != 2 || lstat(argv[1], &root) || !S_ISDIR(root.st_mode)) return 2;
    device = root.st_dev;
    int workers = omp_get_num_procs();
    if (workers > 4) workers = 4;
    #pragma omp parallel num_threads(workers)
    #pragma omp single
    walk(AT_FDCWD, argv[1], &root, NULL, 0);
    return incomplete;
}
