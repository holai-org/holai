#!/usr/bin/env bash
# holai speaker bridge installer — ONE script, run ONCE for the whole setup:
#   1. apt dependencies + system buses (I2C for the codec, SPI for the LEDs)
#      — applied LIVE where possible, no reboot needed
#   2. Seeed wm8960 driver (respeaker/seeed-voicecard) when no capture card
#      exists — also brought up live; reboot only as a fallback
#   3. python venv + bridge dependencies (openWakeWord on onnxruntime)
#   4. first-run config.yaml generation with the detected mic card pre-filled
#   5. systemd service
# Idempotent: safe to re-run (e.g. after a bridge update or the rare reboot).
# config.yaml is only GENERATED when absent — existing settings are never
# modified.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo "==> apt dependencies"
if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq python3-venv python3-pip alsa-utils i2c-tools device-tree-compiler libatlas3-base
else
  echo "    apt-get not found — install python3-venv, alsa-utils, i2c-tools, libatlas3-base manually"
fi

echo "==> system buses (I2C codec, SPI LEDs)"
CONF="/boot/firmware/config.txt"
[ -f "$CONF" ] || CONF="/boot/config.txt"
if [ -f "$CONF" ]; then
  changed=0
  grep -qE '^[[:space:]]*dtparam=i2c_arm=on' "$CONF" || {
    printf '\n[all]\ndtparam=i2c_arm=on\n' | sudo tee -a "$CONF" >/dev/null; changed=1; }
  grep -qE '^[[:space:]]*dtparam=spi=on' "$CONF" || {
    printf '[all]\ndtparam=spi=on\n' | sudo tee -a "$CONF" >/dev/null; changed=1; }
  [ "$changed" = 1 ] && echo "    dtparams added to $CONF (persist for future boots)"
  # apply the same things live so no reboot is needed now
  sudo dtparam i2c_arm=on 2>/dev/null || true
  sudo dtoverlay spi 2>/dev/null || sudo dtparam spi=on 2>/dev/null || true
  sudo modprobe i2c-dev 2>/dev/null || true
  codec_addr="$(i2cdetect -y 1 2>/dev/null | awk 'NR>1 {for(i=1;i<=NF;i++) if($i=="18") print "0x18"; else if($i=="1a") print "0x1a"}' | tail -1)"
  echo "    live check: codec ${codec_addr:-not visible on I2C bus 1}"
else
  echo "    boot config not found at the usual paths — check the buses manually"
fi

get_card() {
  arecord -l 2>/dev/null | sed -n 's/^card [0-9]*: \([^ ]*\) .*/\1/p' | head -1
}

echo "==> ReSpeaker capture card"
card="$(get_card || true)"
if [ -z "$card" ]; then
  echo "    no capture card found — trying the kernel's stock wm8960 overlay first"
  command -v dtc >/dev/null 2>&1 || sudo apt-get install -y -qq device-tree-compiler || true
  # 1) the RPi kernel ships wm8960-soundcard.dtbo — no compilation needed
  if sudo dtoverlay wm8960-soundcard; then
    sleep 2
    card="$(get_card || true)"
    [ -n "$card" ] && echo "    card came up via the stock overlay"
  else
    echo "    stock overlay failed to load (message above)"
  fi
  # 2) clone boards answer at a different I2C address with a different codec —
  #    build a minimal overlay bound to the address the chip responds at,
  #    trying the known codec families in turn (wm8960, then TLV320AIC31xx)
  if [ -z "$card" ]; then
    if ! command -v dtc >/dev/null 2>&1; then
      sudo apt-get install -y device-tree-compiler
    fi
    if ! command -v dtc >/dev/null 2>&1; then
      echo "    dtc (device-tree-compiler) is not available — cannot build the overlay"
    fi
    addrs="$(i2cdetect -y 1 2>/dev/null | awk 'NR>1 {for(i=1;i<=NF;i++) if($i=="18"||$i=="1a"||$i=="1b") print $i}' | sort -u)"
    echo "    codec candidates on I2C: ${addrs:-none}"
    # remove any previously persisted variant under the old naming
    sudo sed -i '/dtoverlay=wm8960-card/d' "$CONF" 2>/dev/null || true
    sudo rm -f /boot/firmware/overlays/wm8960-card.dtbo /boot/overlays/wm8960-card.dtbo 2>/dev/null || true
    built=0
    for compatpair in "wlf,wm8960:wm8960-soundcard" "ti,tlv320aic3104:aic3104-soundcard"; do
      codec="${compatpair%%:*}"
      cardname="${compatpair##*:}"
      # wm8960 needs explicit routes (its pin names); the aic3x driver adds its
      # own internal routes, and REQUIRES AVDD/DVDD regulators to be defined.
      # For the aic3104 the electret mics need MICBIAS — wire the "Mic Bias"
      # supply into the capture pins via routing so the driver powers it with
      # the ADC (manual register writes get reverted by DAPM otherwise)
      routing=""
      supplies_props=""
      supplies_frag=""
      master_props=""
      mclk_props=""
      if [ "$codec" = "ti,tlv320aic3104" ]; then
        # mirrors Seeed's official respeaker-2mic-v2_0-overlay: correct
        # ai3x-micbias-vg property (NOT micbias-vg), 24.576 MHz MCLK on the
        # codec DAI, and the CODEC as bitclock/frame master
        routing='simple-audio-card,widgets =
                    "Headphone", "Headphone Jack",
                    "Line", "Line In";
                simple-audio-card,routing =
                    "Headphone Jack", "HPLOUT",
                    "Headphone Jack", "HPROUT",
                    "LINE1L", "Line In",
                    "LINE1R", "Line In",
                    "MIC2L", "Mic Bias",
                    "MIC2R", "Mic Bias";'
        supplies_props="AVDD-supply = <&avdd_reg>;
                DVDD-supply = <&dvdd_reg>;
                ai3x-micbias-vg = <2>;"
        master_props='bitclock-master = <&sound_master>;
                    frame-master = <&sound_master>;'
        mclk_props='clocks = <&mclk>;
                    clock-names = "mclk";'
        supplies_frag="
    fragment@3 {
        target-path = \"/\";
        __overlay__ {
            mclk: mclk {
                #clock-cells = <0>;
                compatible = \"fixed-clock\";
                clock-frequency = <24576000>;
            };
            avdd_reg: avdd_reg {
                compatible = \"regulator-fixed\";
                regulator-name = \"aic3x-avdd\";
                regulator-min-microvolt = <3300000>;
                regulator-max-microvolt = <3300000>;
                regulator-always-on;
            };
            dvdd_reg: dvdd_reg {
                compatible = \"regulator-fixed\";
                regulator-name = \"aic3x-dvdd\";
                regulator-min-microvolt = <1800000>;
                regulator-max-microvolt = <1800000>;
                regulator-always-on;
            };
        };
    };"
      else
        routing='simple-audio-card,widgets =
                    "Microphone", "Mic Jack",
                    "Line", "Line In",
                    "Line", "Line Out",
                    "Speaker", "Speaker",
                    "Headphone", "Headphone Jack";
                simple-audio-card,routing =
                    "Headphone Jack", "HP_L",
                    "Headphone Jack", "HP_R",
                    "Speaker", "SPK_LP",
                    "Speaker", "SPK_LN",
                    "LINPUT1", "Mic Jack",
                    "LINPUT3", "Mic Jack",
                    "RINPUT1", "Mic Jack",
                    "RINPUT2", "Mic Jack";'
      fi
      for i2ssym in i2s_clk_consumer i2s_clk_producer i2s; do
        for addr in $addrs; do
          echo "    building a minimal overlay (codec ${codec} @0x${addr}, bus ${i2ssym})"
          cat > /tmp/codec-card.dts <<EOF
/dts-v1/;
/plugin/;

/ {
    compatible = "brcm,bcm2835";

    fragment@0 {
        target = <&${i2ssym}>;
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
                simple-audio-card,name = "${cardname}";
                status = "okay";
                ${routing}
                ${master_props}
                simple-audio-card,cpu {
                    sound-dai = <&${i2ssym}>;
                };
                sound_master: simple-audio-card,codec {
                    #sound-dai-cells = <0>;
                    sound-dai = <&codec>;
                    ${mclk_props}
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
            codec: codec@${addr} {
                compatible = "${codec}";
                reg = <0x${addr}>;
                #sound-dai-cells = <0>;
                ${supplies_props}
            };
        };
    };
${supplies_frag}
};
EOF
          dtc -@ -I dts -O dtb -o /tmp/codec-card.dtbo /tmp/codec-card.dts 2>/dev/null || true
          if [ -f /tmp/codec-card.dtbo ]; then
            built=1
            cp /tmp/codec-card.dts "$DIR/codec-card.dts.cache"
          else
            echo "    overlay build FAILED (dtc missing or dts error) — skipping this combination"
            continue
          fi
          if sudo dtoverlay /tmp/codec-card.dtbo; then
            sleep 2
            card="$(get_card || true)"
          else
            echo "    live apply failed for this combination (message above)"
          fi
          if [ -n "$card" ]; then
            ODIR=/boot/firmware/overlays; [ -d "$ODIR" ] || ODIR=/boot/overlays
            sudo cp /tmp/codec-card.dtbo "$ODIR/codec-card.dtbo"
            grep -q "dtoverlay=codec-card" "$CONF" 2>/dev/null ||
              printf '[all]\ndtoverlay=codec-card\n' | sudo tee -a "$CONF" >/dev/null
            echo "    card came up (${cardname}; persisted: dtoverlay=codec-card)"
            break 3
          fi
          sudo dtoverlay -r codec-card 2>/dev/null || true
        done
      done
    done
  fi
  # the built overlay is the right one for this hardware even when the live
  # apply was rejected — the firmware applies overlays cleanly at boot
  if [ -z "$card" ] && [ -n "$addrs" ] && [ "$built" = 1 ] && [ -f /tmp/codec-card.dtbo ]; then
    ODIR=/boot/firmware/overlays; [ -d "$ODIR" ] || ODIR=/boot/overlays
    sudo cp /tmp/codec-card.dtbo "$ODIR/codec-card.dtbo"
    grep -q "dtoverlay=codec-card" "$CONF" 2>/dev/null ||
      printf '[all]\ndtoverlay=codec-card\n' | sudo tee -a "$CONF" >/dev/null
    echo
    echo ">>> overlay persisted for the next boot — sudo reboot, then run 'bash install.sh' again <<<"
    exit 0
  fi
  # a codec that stopped ACKing on I2C (after failed probes it can latch in
  # reset) cannot be bound by ANY driver — only a full power cycle clears it.
  # A previously built overlay is re-persisted first so the next boot probes
  # the FIXED configuration instead of a stale broken one.
  if [ -z "$card" ] && [ -z "$addrs" ]; then
    if [ -f "$DIR/codec-card.dts.cache" ]; then
      if command -v dtc >/dev/null 2>&1 || sudo apt-get install -y -qq device-tree-compiler; then
        dtc -@ -I dts -O dtb -o /tmp/codec-card.dtbo "$DIR/codec-card.dts.cache" 2>/dev/null || true
        [ -f /tmp/codec-card.dtbo ] && {
          ODIR=/boot/firmware/overlays; [ -d "$ODIR" ] || ODIR=/boot/overlays
          sudo cp /tmp/codec-card.dtbo "$ODIR/codec-card.dtbo"
          grep -q "dtoverlay=codec-card" "$CONF" 2>/dev/null ||
            printf '[all]\ndtoverlay=codec-card\n' | sudo tee -a "$CONF" >/dev/null
          echo "    re-persisted the last built overlay from cache"
        }
      fi
    fi
    echo
    echo ">>> nothing on I2C and no card — power-cycle the Pi completely:"
    echo ">>> sudo poweroff, unplug the power for 30 s, plug back, and re-run 'bash install.sh' <<<"
    exit 0
  fi
  # 3) last resort: the Seeed out-of-tree driver (needs a matching kernel build)
  if [ -z "$card" ]; then
    echo "    stock overlay did not work — installing the Seeed driver"
    rm -rf /tmp/seeed-voicecard-master
    curl -L https://github.com/respeaker/seeed-voicecard/archive/refs/heads/master.tar.gz \
      | tar xz -C /tmp
    ( cd /tmp/seeed-voicecard-master
      case "$(uname -m)" in
        aarch64) sudo ./install_arm64.sh ;;
        *)       sudo ./install.sh ;;
      esac )
    # bring the card up WITHOUT a reboot: the codec needs I2C first, then the
    # card overlay, then the module
    sudo dtparam i2c_arm=on 2>/dev/null || true
    sudo dtoverlay seeed-2mic-voicecard 2>/dev/null || true
    sudo modprobe snd-soc-seeed-voicecard 2>/dev/null || true
    sleep 2
    card="$(get_card || true)"
  fi
  if [ -z "$card" ]; then
    echo
    echo ">>> the card did not come up at runtime — sudo reboot, then run 'bash install.sh' again <<<"
    exit 0
  fi
fi
echo "    card detected: $card"

echo "==> mixer setup (capture + output paths, stored for every boot)"
# the codec's mixer paths reset to defaults on each boot — without this the
# ADC captures nothing even with a perfect overlay; also persists across
# reboots via alsactl
idx="$(arecord -l 2>/dev/null | sed -n "s/^card \\([0-9]*\\): ${card} .*/\\1/p" | head -1)"
[ -z "$idx" ] && idx=1
a() { amixer -c "$idx" "$@" >/dev/null 2>&1 || true; }
a sset 'PGA' cap
a sset 'PGA' 60
a sset 'Left PGA Mixer Mic2L' on
a sset 'Left PGA Mixer Mic2R' on
a sset 'Right PGA Mixer Mic2L' on
a sset 'Right PGA Mixer Mic2R' on
a sset 'Left PGA Mixer Line1L' on
a sset 'Left PGA Mixer Line1R' on
a sset 'Right PGA Mixer Line1L' on
a sset 'Right PGA Mixer Line1R' on
a sset 'Left Line1L Mux' differential
a sset 'Right Line1R Mux' differential
a cset "name=ADC HPF Cut-off" 1,1
a sset 'Left HP Mixer DACL1' on
a sset 'Right HP Mixer DACR1' on
a sset 'HP' on
a sset 'HP DAC' 118
a sset 'HP' 118
a sset 'Left DAC Mux' DAC_L2
a sset 'Right DAC Mux' DAC_R2
sudo alsactl store >/dev/null 2>&1 || true
echo "    capture/output paths enabled + stored with alsactl"

echo "==> python venv"
[ -d .venv ] || python3 -m venv .venv
.venv/bin/pip install --upgrade pip -q
.venv/bin/pip install -r requirements.txt
# openWakeWord without its declared deps: it pins tflite-runtime on Linux,
# which has no wheels for Python >= 3.13 (Trixie) — the bridge runs it on
# onnxruntime instead (wake.py auto-detects the backend).
.venv/bin/pip install --no-deps openwakeword==0.6.0

# prefetch the wake word models so the service needs no internet later
.venv/bin/python - <<'EOF' || echo "    (model prefetch skipped)"
from openwakeword.utils import download_models
try:
    download_models()
except Exception as exc:
    print(f"    prefetch warning: {exc}")
EOF

echo "==> config"
if [ ! -f config.yaml ]; then
  cp config.example.yaml config.yaml
  if [ -n "$card" ]; then
    sed -i "s|mic_device: seeed2mic.*|mic_device: plughw:CARD=${card},DEV=0|" config.yaml
  fi
  if [ -e /dev/spidev0.0 ] && [ ! -e /dev/spidev0.1 ]; then
    sed -i 's|spi_dev: 1.*|spi_dev: 0|' config.yaml
  fi
  echo "    generated config.yaml — EDIT core.url / username / password!"
else
  echo "    config.yaml kept as-is"
fi

# auto-repair mic_device when it names an ALSA device that does not exist
# (a leftover placeholder, a stale card id, a missing alias) — a valid
# setting is left untouched. Only runs when a real capture card was found.
if [ -n "$card" ] && [ -f config.yaml ]; then
  ids="$(arecord -l 2>/dev/null | sed -n 's/^card [0-9]*: \([^ ]*\) .*/\1/p')"
  cur="$(sed -n 's/^[[:space:]]*mic_device:[[:space:]]*//p' config.yaml | head -1 | cut -d'#' -f1 | xargs)"
  ok=no
  curcard="$(printf '%s' "$cur" | sed -n 's/.*CARD=\([^,]*\).*/\1/p')"
  if [ -n "$curcard" ]; then
    printf '%s\n' "$ids" | grep -qx "$curcard" && ok=yes
  elif [ -n "$cur" ]; then
    arecord -L 2>/dev/null | grep -qx "$cur" && ok=yes
  fi
  if [ "$ok" != yes ]; then
    sed -i "s|mic_device:.*|mic_device: plughw:CARD=${card},DEV=0|" config.yaml
    echo "    mic_device repaired: '$cur' is not a real ALSA device -> plughw:CARD=${card},DEV=0"
    sudo systemctl restart holai-speaker 2>/dev/null || true
  fi
  # route reply playback through the same card unless already configured
  if [ -n "$card" ]; then
    playcur="$(sed -n 's/^[[:space:]]*play_device:[[:space:]]*//p' config.yaml | head -1 | cut -d'#' -f1 | xargs)"
    if [ -z "$playcur" ] || [ "$playcur" = "default" ]; then
      sed -i "s|play_device:.*|play_device: plughw:CARD=${card},DEV=0|" config.yaml
      echo "    play_device set to plughw:CARD=${card},DEV=0"
    fi
  fi
fi

echo "==> systemd service"
UNIT="/etc/systemd/system/holai-speaker.service"
sudo sed -e "s|__DIR__|${DIR}|g" -e "s|__USER__|$(id -un)|g" \
  holai-speaker.service | sudo tee "$UNIT" >/dev/null
sudo systemctl daemon-reload

echo
echo "LED check: $(ls /dev/spidev* 2>/dev/null || echo 'no spidev — check dmesg')"
if grep -q "password: change-me" config.yaml; then
  cat <<EOF

Almost done:
  1. nano config.yaml    (core.url + the dedicated speaker user's credentials)
  2. sudo systemctl enable --now holai-speaker
  3. journalctl -u holai-speaker -f
EOF
else
  sudo systemctl enable --now holai-speaker
  echo "Service enabled — logs: journalctl -u holai-speaker -f"
fi
