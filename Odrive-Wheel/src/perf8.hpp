#pragma once
// Included once in board_v3.cpp, after the axis definitions.
#include "cmdparser.h"
#include <cstdio>
#include <cstring>
namespace perf8 {
constexpr unsigned N=4400;
static_assert(CONTROL_TIMER_PERIOD_TICKS * 8000u == TIM_1_8_CLOCK_HZ);
enum Mode : uint32_t { Idle, Armed, Capture, Done, Gap };
static uint32_t mode, count, last_tick, stop_at, generation;
static float velocity[N], iq[N];
static int16_t torque[N];
static inline uint32_t get(const uint32_t& n) { return __atomic_load_n(&n,__ATOMIC_ACQUIRE); }
static inline void put(uint32_t& n,uint32_t v) { __atomic_store_n(&n,v,__ATOMIC_RELEASE); }
static inline void sample(uint32_t tick) {
    if (__atomic_load_n(&mode,__ATOMIC_RELAXED) != Capture) return;
    const unsigned i = count;
    if (i && uint32_t(tick - last_tick) != CONTROL_TIMER_PERIOD_TICKS) {
        put(mode,Gap);
        return;
    }
    last_tick=tick;
    velocity[i]=axes[0].encoder_.vel_estimate_.any().value_or(__builtin_nanf(""));
    iq[i]=axes[0].motor_.current_control_.Iq_measured_;
    float tm=axes[0].controller_.torque_output_.any().value_or(-100.0f)*1000.0f;
    torque[i]=(tm>=-32767.0f && tm<=32767.0f) ? (int16_t)tm : INT16_MIN;
    __atomic_store_n(&count,i+1,__ATOMIC_RELAXED);
    if(i+1==N) put(mode,Done);
}
}
extern "C" void perf8_effect(unsigned state, int magnitude) {
    using namespace perf8;
    if (state==1 && magnitude==-32767 && get(mode)==Armed) {
        put(mode,Capture);
    } else if (state==3 && get(mode)==Capture && !get(stop_at)) {
        put(stop_at,get(count));
    }
}
extern "C" int perf8_cmd(uint8_t,CmdType type,const char* v,char* r,size_t s) {
    using namespace perf8;
    if(type==CMD_TYPE_EXEC) {
        uint32_t previous = get(mode);
        if (previous == Capture || previous == Armed) return -1;
        put(mode,Idle);
        put(count,0); put(stop_at,0); ++generation;
        put(mode,Armed);
    }
    if(type==CMD_TYPE_GET || type==CMD_TYPE_EXEC) {
        snprintf(r,s,"P8,%lu,%lu,%lu,%lu",(unsigned long)generation,(unsigned long)get(mode),
                 (unsigned long)get(count),(unsigned long)get(stop_at));
        return 0;
    }
    if(type!=CMD_TYPE_SET || !v || get(mode)!=Done || s<101) return -1;
    unsigned i=0;
    if(!*v) return -1;
    for(;*v;++v) {
        if(*v<'0' || *v>'9') return -1;
        i=i*10+(*v-'0');
        if(i>=N) return -1;
    }
    if(i%5) return -1;
    static constexpr char hex[]="0123456789abcdef";
    auto emit=[&](const void* p,unsigned bytes) {
        auto b=static_cast<const unsigned char*>(p);
        for(unsigned k=0;k<bytes;k++) { *r++=hex[b[k]>>4]; *r++=hex[b[k]&15]; }
    };
    for(unsigned j=i;j<i+5;j++) {
        emit(velocity+j,4); emit(iq+j,4); emit(torque+j,2);
    }
    *r=0;
    return 0;
}
