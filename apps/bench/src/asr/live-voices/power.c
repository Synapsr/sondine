// The whole machine's GPU power, without root: the SoC's own energy counter, through IOReport, a private library
// (what powermetrics reads). Another program's work counts too: compare with the same minutes without. An M2 gives
// its CPU, Neural Engine and DRAM counters to root only.
//
//   clang -O2 power.c -lIOReport -framework CoreFoundation -o power
//   power SECONDS [COUNT]      one JSON line per period: watts of the GPU, and the 1-min load
#include <CoreFoundation/CoreFoundation.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct IOReportSubscription * IOReportSubscriptionRef;
CFMutableDictionaryRef  IOReportCopyChannelsInGroup(CFStringRef, CFStringRef, uint64_t, uint64_t, uint64_t);
IOReportSubscriptionRef IOReportCreateSubscription(void *, CFMutableDictionaryRef, CFMutableDictionaryRef *, uint64_t, CFTypeRef);
CFDictionaryRef         IOReportCreateSamples(IOReportSubscriptionRef, CFMutableDictionaryRef, CFTypeRef);
CFDictionaryRef         IOReportCreateSamplesDelta(CFDictionaryRef, CFDictionaryRef, CFTypeRef);
CFStringRef             IOReportChannelGetChannelName(CFDictionaryRef);
CFStringRef             IOReportChannelGetUnitLabel(CFDictionaryRef);
int64_t                 IOReportSimpleGetIntegerValue(CFDictionaryRef, int32_t);

static double joules(CFDictionaryRef channel) {
    char unit[16] = "";
    CFStringRef label = IOReportChannelGetUnitLabel(channel);
    if (label != NULL) CFStringGetCString(label, unit, sizeof unit, kCFStringEncodingUTF8);
    const double scale = strncmp(unit, "nJ", 2) == 0 ? 1e-9 : strncmp(unit, "uJ", 2) == 0 ? 1e-6 : 1e-3;
    return (double) IOReportSimpleGetIntegerValue(channel, 0) * scale;
}

int main(int argc, char ** argv) {
    if (argc < 2) return fprintf(stderr, "usage: power SECONDS [COUNT]\n"), 2;
    const int seconds = atoi(argv[1]), count = argc > 2 ? atoi(argv[2]) : 1;
    CFMutableDictionaryRef channels = IOReportCopyChannelsInGroup(CFSTR("Energy Model"), NULL, 0, 0, 0), chosen = NULL;
    IOReportSubscriptionRef subscription = channels ? IOReportCreateSubscription(NULL, channels, &chosen, 0, NULL) : NULL;
    if (subscription == NULL || seconds < 1) return fprintf(stderr, "power: no energy counters\n"), 1;
    CFDictionaryRef before = IOReportCreateSamples(subscription, chosen, NULL);
    for (int i = 0; i < count; i++) {
        sleep((unsigned) seconds);
        CFDictionaryRef after = IOReportCreateSamples(subscription, chosen, NULL);
        CFDictionaryRef delta = IOReportCreateSamplesDelta(before, after, NULL);
        CFArrayRef      list  = CFDictionaryGetValue(delta, CFSTR("IOReportChannels"));
        double gpu = 0, load = 0;
        for (CFIndex k = 0; k < CFArrayGetCount(list); k++) {
            CFDictionaryRef channel = CFArrayGetValueAtIndex(list, k);
            char            name[64] = "";
            CFStringGetCString(IOReportChannelGetChannelName(channel), name, sizeof name, kCFStringEncodingUTF8);
            if (strcmp(name, "GPU Energy") == 0) gpu += joules(channel);
        }
        getloadavg(&load, 1);
        printf("{\"gpu_w\":%.3f,\"load\":%.1f}\n", gpu / seconds, load);
        fflush(stdout);
        CFRelease(delta);
        CFRelease(before);
        before = after;
    }
    return 0;
}
