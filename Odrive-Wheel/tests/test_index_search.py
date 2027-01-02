"""Exercise the production Z-search routine with simulated encoder/lockin IO.

Uses the same compiler/WASI options as test_forge_v108.py; no board is needed.
"""
from pathlib import Path
import sys

sys.dont_write_bytecode = True
import test_forge_v108 as harness


def source():
    root = Path(__file__).resolve().parents[2]
    encoder = (root / 'ODrive-fw-v0.5.6/ODrive-fw-v0.5.6/Firmware/'
               'MotorControl/encoder.cpp').read_text(encoding='utf-8')
    start = encoder.index('bool Encoder::run_index_search() {')
    end = encoder.index('bool Encoder::run_direction_find()', start)
    return r'''
#include <cassert>
#include <cstdint>
#include <functional>
#include <iostream>
#include <limits>
static uint32_t tick;
uint32_t HAL_GetTick() { return tick; }
struct Encoder;
struct Axis {
    struct LockinConfig_t {
        bool finish_on_vel=true, finish_on_distance=true, finish_on_enc_idx=false;
    };
    struct { LockinConfig_t calibration_lockin; } config_;
    Encoder* encoder;
    bool armed=false, called=false;
    unsigned iterations=0;
    std::function<void(unsigned)> step;
    bool run_lockin_spin(const LockinConfig_t&, bool, std::function<bool(bool)>);
};
struct Encoder {
    enum Error { ERROR_CPR_POLEPAIRS_MISMATCH=1, ERROR_INDEX_NOT_FOUND_YET=2 };
    struct { int32_t cpr=3600; bool use_index=false; } config_;
    Axis* axis_;
    int32_t shadow_count_=0;
    bool index_found_=true, subscribed=false;
    int error_=0;
    void set_error(Error e) { error_ |= e; }
    void set_idx_subscribe() { subscribed=true; }
    bool run_index_search();
};
bool Axis::run_lockin_spin(const LockinConfig_t& cfg, bool remain,
                          std::function<bool(bool)> cb) {
    assert(!remain && !cfg.finish_on_vel && !cfg.finish_on_distance && cfg.finish_on_enc_idx);
    assert(!encoder->index_found_ && encoder->subscribed && encoder->config_.use_index);
    called=true; armed=true;
    bool success=false;
    for (iterations=0; iterations<6000; ++iterations) {
        step(iterations);
        // Production lockin checks Z before invoking the search callback.
        if (encoder->index_found_) { success=true; break; }
        if (!cb(true)) break;
        ++tick;
    }
    assert(iterations<6000 && "search did not terminate");
    armed=false;
    return success;
}
''' + encoder[start:end] + r'''
int main() {
    for (int scenario=0; scenario<8; ++scenario) {
        Axis axis;
        Encoder enc;
        enc.axis_=&axis; axis.encoder=&enc;
        tick=scenario==1 ? UINT32_MAX-2000u : 0u;
        const uint32_t start=tick;
        if (scenario==6) enc.shadow_count_=INT32_MAX-20;
        if (scenario==7) enc.config_.cpr=0;
        axis.step=[&](unsigned n) {
            switch (scenario) {
                case 0: case 1: break; // Blocked rotor, including tick wrap.
                case 2: enc.shadow_count_+=10; break; // Positive travel.
                case 3: enc.shadow_count_-=10; break; // Negative travel.
                case 4: enc.shadow_count_+=(n%2 ? -10 : 10); break;
                case 5:
                    enc.shadow_count_+=10;
                    if (n==20) { // Accepted Z applies a large index_offset.
                        enc.shadow_count_=1000000; enc.index_found_=true;
                    }
                    break;
                case 6:
                    enc.shadow_count_=static_cast<int32_t>(
                        static_cast<uint32_t>(enc.shadow_count_)+10u);
                    break;
            }
        };
        const bool result=enc.run_index_search();
        assert(!axis.armed);
        // Saved calibration settings must remain unchanged.
        assert(axis.config_.calibration_lockin.finish_on_vel);
        assert(axis.config_.calibration_lockin.finish_on_distance);
        assert(!axis.config_.calibration_lockin.finish_on_enc_idx);
        if (scenario==5) {
            assert(result && enc.error_==0 && axis.iterations==20);
        } else if (scenario==7) {
            assert(!result && !axis.called && enc.error_==Encoder::ERROR_CPR_POLEPAIRS_MISMATCH);
        } else {
            assert(!result && enc.error_==Encoder::ERROR_INDEX_NOT_FOUND_YET);
            if (scenario<=1) assert(tick-start==5000u);
            else assert(axis.iterations==399); // 4000 counts = 400 degrees.
        }
    }
    std::cout << "PASS: Z found, 400-degree total travel, reversal, 5s timeout, counter/tick wrap, invalid CPR, saved settings\n";
}
'''


if __name__ == '__main__':
    harness.source = source
    harness.main()
