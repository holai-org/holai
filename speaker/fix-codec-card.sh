#!/usr/bin/env bash
# One-shot helper: build + persist the aic3104 codec overlay for clone
# ReSpeaker-style HATs (codec at I2C 0x18), then instruct the power cycle.
# Safe to run repeatedly. After this: sudo poweroff, unplug 30 s, boot.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"

echo "==> writing the overlay source"
cat > /tmp/codec-card.dts <<'EOF'
/dts-v1/;
/plugin/;

/ {
    compatible = "brcm,bcm2835";

    fragment@0 {
        target = <&i2s_clk_consumer>;
        __overlay__ {
            status = "okay";
        };
    };

    fragment@1 {
        target-path = "/";
        __overlay__ {
            sound_codec {
                compatible = "simple-audio-card";
                simple-audio-card,format = "i2s";
                simple-audio-card,name = "aic3104-soundcard";
                status = "okay";
                simple-audio-card,widgets =
                    "Headphone", "Headphone Jack",
                    "Line", "Line In";
                simple-audio-card,routing =
                    "Headphone Jack", "HPLOUT",
                    "Headphone Jack", "HPROUT",
                    "LINE1L", "Line In",
                    "LINE1R", "Line In",
                    "MIC2L", "Mic Bias",
                    "MIC2R", "Mic Bias";
                bitclock-master = <&sound_master>;
                frame-master = <&sound_master>;
                simple-audio-card,cpu {
                    sound-dai = <&i2s_clk_consumer>;
                };
                sound_master: simple-audio-card,codec {
                    #sound-dai-cells = <0>;
                    sound-dai = <&codec>;
                    clocks = <&mclk>;
                    clock-names = "mclk";
                };
            };
        };
    };

    fragment@2 {
        target = <&i2c1>;
        __overlay__ {
            #address-cells = <1>;
            #size-cells = <0>;
            status = "okay";
            codec: codec@18 {
                compatible = "ti,tlv320aic3104";
                reg = <0x18>;
                #sound-dai-cells = <0>;
                AVDD-supply = <&avdd_reg>;
                DVDD-supply = <&dvdd_reg>;
                ai3x-micbias-vg = <2>;   /* MICBIAS 2.5 V — Seeed's official
                                            property name for the aic3x
                                            driver (NOT "micbias-vg") */
            };
        };
    };

    fragment@3 {
        target-path = "/";
        __overlay__ {
            mclk: mclk {
                #clock-cells = <0>;
                compatible = "fixed-clock";
                clock-frequency = <24576000>;
            };
            avdd_reg: avdd_reg {
                compatible = "regulator-fixed";
                regulator-name = "aic3x-avdd";
                regulator-min-microvolt = <3300000>;
                regulator-max-microvolt = <3300000>;
                regulator-always-on;
            };
            dvdd_reg: dvdd_reg {
                compatible = "regulator-fixed";
                regulator-name = "aic3x-dvdd";
                regulator-min-microvolt = <1800000>;
                regulator-max-microvolt = <1800000>;
                regulator-always-on;
            };
        };
    };
};
EOF

echo "==> compiling"
if ! command -v dtc >/dev/null 2>&1; then
  sudo apt-get install -y device-tree-compiler
fi
dtc -@ -I dts -O dtb -o /tmp/codec-card.dtbo /tmp/codec-card.dts

echo "==> persisting"
ODIR=/boot/firmware/overlays; [ -d "$ODIR" ] || ODIR=/boot/overlays
sudo cp /tmp/codec-card.dtbo "$ODIR/codec-card.dtbo"
# remove stale variants under old names so only the fixed one applies
sudo sed -i '/dtoverlay=wm8960-card/d' /boot/firmware/config.txt 2>/dev/null || true
sudo rm -f /boot/firmware/overlays/wm8960-card.dtbo /boot/overlays/wm8960-card.dtbo 2>/dev/null || true
grep -q "dtoverlay=codec-card" /boot/firmware/config.txt 2>/dev/null ||
  printf '[all]\ndtoverlay=codec-card\n' | sudo tee -a /boot/firmware/config.txt >/dev/null
cp /tmp/codec-card.dts "$DIR/codec-card.dts.cache"

echo
echo "Persisted. Now:"
echo "  1. sudo poweroff"
echo "  2. unplug the power adapter for ~30 s, plug back, wait for boot"
echo "  3. dmesg | grep -iE 'aic3|asoc' | tail -5"
echo "  4. arecord -l          (expect: card N: soundcard [aic3104-soundcard])"
echo "  5. cd ~/speaker && bash install.sh"
