/* Pure-ASCII supplemental seeding helper for the optional pttweb + boardd
 * Docker image (Dockerfile.web). Kept separate from minptt_seed.c so the
 * BBS-only classic/nest GHCR image cache keys stay unchanged.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

#include "bbs.h"
#include "gem_svc.h"

/* Matches ptt/pttweb pttbbs/struct.go BoardOver18 = 0x01000000 (1 << 24). */
#ifdef BRD_OVER18
#define MINPTT_BRD_OVER18 BRD_OVER18
#else
#define MINPTT_BRD_OVER18 0x01000000u
#endif

static int board_exists(FILE *fp, const char *name) {
    boardheader_t existing;
    rewind(fp);
    while (fread(&existing, sizeof(existing), 1, fp) == 1) {
        if (existing.brdname[0] && strcasecmp(existing.brdname, name) == 0) {
            return 1;
        }
    }
    return 0;
}

static int seed_web_boards(void) {
    if (chdir(BBSHOME) != 0) {
        perror("chdir(BBSHOME)");
        return 1;
    }
    FILE *fp = fopen(".BRD", "a+b");
    if (!fp) {
        perror("fopen(.BRD)");
        return 1;
    }

    const char *name = "TestOver18";
    if (!board_exists(fp, name)) {
        boardheader_t b;
        memset(&b, 0, sizeof(b));
        STRLCPY(b.brdname, name);
        STRLCPY(b.bclass, "TEST");
        STRLCPY(b.desc, "Over-18 Gate E2E Test Board");
        b.brdattr = MINPTT_BRD_OVER18;
        b.level = 0;
        b.gid = 5; /* Citizen square group created by initbbs */

        if (fseek(fp, 0, SEEK_END) != 0 || fwrite(&b, sizeof(b), 1, fp) != 1) {
            perror("fwrite(.BRD)");
            fclose(fp);
            return 1;
        }
        printf("minptt_seed_web: added board %s (brdattr=0x%x)\n", name, b.brdattr);
    }
    if (fclose(fp) != 0) {
        perror("fclose(.BRD)");
        return 1;
    }

    char bpath[256];
    setbpath(bpath, name);
    Mkdir(bpath);

    char root[GEM_ROOT_SIZE];
    snprintf(root, sizeof(root), "board:%s", name);
    if (gem_root_create(root) < 0 && !gem_last_error_is(GEM_ERR_AREA_EXISTS)) {
        fprintf(stderr, "minptt_seed_web: gem_root_create(%s) failed: %s\n",
                root, gem_last_error());
        return 1;
    }
    return 0;
}

static int find_board_idx(const char *name) {
    for (int i = 0; i < MAX_BOARD; i++) {
        if (SHM->bcache[i].brdname[0] && strcasecmp(SHM->bcache[i].brdname, name) == 0) {
            return i;
        }
    }
    return -1;
}

static int seed_hotboards(void) {
    attach_SHM();
    static const char *kPreferred[] = {
        "TestClassic",
        "TestOver18",
        "TestIP",
        "TestNest",
        "TestFast",
        "TestFavA",
        "TestFavB",
    };
    int count = 0;
    for (size_t k = 0; k < ARRAY_SIZE(kPreferred) && count < MAX_HOTBOARDS; k++) {
        int idx = find_board_idx(kPreferred[k]);
        if (idx < 0) continue;
        SHM->hotboards.bids[count++] = idx;
        if (SHM->brt[idx].nuser == 0) {
            SHM->brt[idx].nuser = 2;
        }
    }
    SHM->hotboards.num = count;
    printf("minptt_seed_web: populated SHM->hotboards.num=%d\n", count);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--boards") == 0) {
        return seed_web_boards();
    }
    if (argc == 2 && strcmp(argv[1], "--hotboards") == 0) {
        return seed_hotboards();
    }
    fprintf(stderr, "usage: %s --boards | --hotboards\n", argv[0]);
    return 2;
}
