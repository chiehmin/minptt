/* Pure-ASCII deterministic seeding helper for MinPtt's isolated Docker pttbbs
 * E2E container. Compiled inside pttbbs/util/ alongside initbbs.c so it shares
 * the exact boardheader_t layout, BRD_* flags, gem.svc client, and genpasswd().
 *
 * Note: pttbbs.mk compiles C sources with -finput-charset=big5 and -Werror, so
 * keep this file strictly ASCII with zero warnings.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

#include "bbs.h"
#include "gem_svc.h"

typedef struct {
    const char *name;
    const char *bclass;
    const char *desc;
    uint32_t brdattr;
    uint8_t fastcomment_pause;
    uint8_t post_limit_logins;
} seed_board_t;

static const seed_board_t kSeedBoards[] = {
    {
        "TestClassic",
        "TEST",
        "Classic PTT1 E2E Test Board",
        0,
        0,
        0,
    },
    {
        "TestIP",
        "TEST",
        "IP-Logging Aligned Board",
        BRD_COMMENT_SHOWIP | BRD_ALIGNEDCMT,
        0,
        0,
    },
    {
        "TestAlign",
        "TEST",
        "Non-IP Aligned Classic Board",
        BRD_ALIGNEDCMT,
        0,
        0,
    },
    {
        "TestIPRaw",
        "TEST",
        "IP-Logging Unaligned Board",
        BRD_COMMENT_SHOWIP,
        0,
        0,
    },
    {
        "TestFast",
        "TEST",
        "Fast-Comment Cooldown 2s Board",
        BRD_COMMENT_SHOWIP | BRD_ALIGNEDCMT | BRD_NO_FAST_COMMENT,
        2,
        0,
    },
    {
        "TestNoBoo",
        "TEST",
        "No-Downvote Classic Board",
        BRD_NO_DOWNVOTE,
        0,
        0,
    },
    {
        "TestLock",
        "TEST",
        "Post Login-Limit Guard Board",
        0,
        0,
        200,
    },
    {
        "TestNoCmt",
        "TEST",
        "Comments Disabled Board",
        BRD_NO_COMMENTS,
        0,
        0,
    },
    {
        "TestNoDel",
        "TEST",
        "No Self-Delete Post Board",
        BRD_NOSELFDELPOST,
        0,
        0,
    },
    {
        "TestAnon",
        "TEST",
        "Default Anonymous Board",
        BRD_ANONYMOUS | BRD_DEFAULTANONYMOUS,
        0,
        0,
    },
    {
        "TestAnonOpt",
        "TEST",
        "Optional Anonymous Board",
        BRD_ANONYMOUS,
        0,
        0,
    },
    {
        "TestFavA",
        "TEST",
        "Favorite Sync Test Board A",
        0,
        0,
        0,
    },
    {
        "TestFavB",
        "TEST",
        "Favorite Sync Test Board B",
        0,
        0,
        0,
    },
#if IS_ENABLED(CONFIG_NEST)
    /* BRDNAME_SIZE is 13 (max 12 ASCII chars + NUL). */
    {
        "TestNest",
        "TEST",
        "Nest Multiline & Rating Board",
        BRD_SCORE,
        0,
        0,
    },
    {
        "TestNestUp",
        "TEST",
        "Nest Rating Upvote-Only Board",
        BRD_SCORE | BRD_NO_DOWNVOTE,
        0,
        0,
    },
    {
        "TestNestRO",
        "TEST",
        "Nest Read-Only Comments Board",
        BRD_SCORE | BRD_COMMENT_READONLY,
        0,
        0,
    },
#endif
};

static int gem_answers(void) {
    return gem_stat("site", NULL) == 0 || !gem_last_error_is("bbs_gem_unavailable");
}

static int ensure_gem_running(void) {
    if (gem_answers()) {
        return 0;
    }
    if (!dashf("bin/gem.svc")) {
        fprintf(stderr, "minptt_seed: bin/gem.svc is not installed\n");
        return -1;
    }
    if (system("bin/gem.svc >/dev/null") == -1) {
        fprintf(stderr, "minptt_seed: failed to start bin/gem.svc\n");
        return -1;
    }
    for (int i = 0; i < 100; i++) {
        if (gem_answers()) {
            return 0;
        }
        usleep(100 * 1000);
    }
    fprintf(stderr, "minptt_seed: gem.svc did not answer: %s\n", gem_last_error());
    return -1;
}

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

static int seed_boards(void) {
    if (chdir(BBSHOME) != 0) {
        perror("chdir(BBSHOME)");
        return 1;
    }
    if (ensure_gem_running() != 0) {
        return 1;
    }

    FILE *fp = fopen(".BRD", "a+b");
    if (!fp) {
        perror("fopen(.BRD)");
        return 1;
    }

    for (size_t i = 0; i < ARRAY_SIZE(kSeedBoards); i++) {
        const seed_board_t *spec = &kSeedBoards[i];
        char bpath[256];
        char root[GEM_ROOT_SIZE];

        if (!board_exists(fp, spec->name)) {
            boardheader_t b;
            memset(&b, 0, sizeof(b));
            STRLCPY(b.brdname, spec->name);
            STRLCPY(b.bclass, spec->bclass);
            STRLCPY(b.desc, spec->desc);
            b.brdattr = spec->brdattr;
            b.fastcomment_pause = spec->fastcomment_pause;
            b.post_limit_logins = spec->post_limit_logins;
            b.level = 0;
            b.gid = 5; /* Citizen square group created by initbbs */

            if (fseek(fp, 0, SEEK_END) != 0 || fwrite(&b, sizeof(b), 1, fp) != 1) {
                perror("fwrite(.BRD)");
                fclose(fp);
                return 1;
            }
            printf("minptt_seed: added board %s (brdattr=0x%x pause=%u logins=%u)\n",
                   spec->name, (unsigned)spec->brdattr,
                   (unsigned)spec->fastcomment_pause,
                   (unsigned)spec->post_limit_logins);
        }

        setbpath(bpath, spec->name);
        Mkdir(bpath);

        snprintf(root, sizeof(root), "board:%s", spec->name);
        if (gem_root_create(root) < 0 && !gem_last_error_is(GEM_ERR_AREA_EXISTS)) {
            fprintf(stderr, "minptt_seed: gem_root_create(%s) failed: %s\n",
                    root, gem_last_error());
            fclose(fp);
            return 1;
        }
    }

    if (fclose(fp) != 0) {
        perror("fclose(.BRD)");
        return 1;
    }
    return 0;
}

static int hash_password(const char *plain) {
    size_t len = plain ? strlen(plain) : 0;
    if (len == 0 || len > 7) {
        /* person.ctl create-user stores password_hash in both FHash and BHash,
         * and BOF_SITE_FHASH_SIZE is 16 bytes; keep seeded test passwords <= 7
         * ASCII chars so the 13-char fcrypt hash matches checkuser_passwd().
         */
        fprintf(stderr, "minptt_seed: --hash-pw expects 1..7 ASCII characters\n");
        return 2;
    }
    const char *hashed = genpasswd(plain);
    if (!hashed || !hashed[0]) {
        fprintf(stderr, "minptt_seed: genpasswd failed\n");
        return 1;
    }
    printf("%s\n", hashed);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--boards") == 0) {
        return seed_boards();
    }
    if (argc == 3 && strcmp(argv[1], "--hash-pw") == 0) {
        return hash_password(argv[2]);
    }
    fprintf(stderr, "usage: %s --boards | --hash-pw <1..7-char-password>\n", argv[0]);
    return 2;
}
