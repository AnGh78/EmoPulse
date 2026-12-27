"""命令行心率桥接：让电脑用自带蓝牙直连标准 BLE 心率设备（服务 0x180D），
把实时 BPM 推给 EmoPulse 的 HTTP 入口。适用于浏览器不支持 Web Bluetooth 的情况。

用法：
    python tools/ble_hr_bridge.py --scan                 # 扫描附近广播心率服务的设备
    python tools/ble_hr_bridge.py --address AA:BB:...    # 连接指定设备并推送
    python tools/ble_hr_bridge.py --simulate             # 不连蓝牙，模拟 72 bpm 左右推送

前置：手环需开启“心率广播”。EmoPulse 服务默认在 http://127.0.0.1:8765
"""
from __future__ import annotations

import argparse
import asyncio
import math
import random
import time
from typing import Iterable

import httpx

HR_SERVICE = "0000180d-0000-1000-8000-00805f9b34fb"
HR_MEASUREMENT = "00002a37-0000-1000-8000-00805f9b34fb"


def parse_hr(value: bytearray | bytes) -> tuple[int, list[float]]:
    """按 BLE Heart Rate Measurement 规范解析 BPM 与 RR 间期（毫秒）。"""
    flags = value[0]
    offset = 1
    if flags & 0x01:
        bpm = int.from_bytes(value[offset:offset + 2], "little")
        offset += 2
    else:
        bpm = value[offset]
        offset += 1
    if flags & 0x08:  # 能量消耗字段
        offset += 2
    rr: list[float] = []
    if flags & 0x10:  # RR 间期字段，单位 1/1024 秒
        while offset + 1 < len(value):
            raw = int.from_bytes(value[offset:offset + 2], "little")
            rr.append(round(raw * 1000 / 1024, 1))
            offset += 2
    return bpm, rr


async def scan(timeout: float = 8.0) -> None:
    from bleak import BleakScanner

    print(f"扫描 {timeout:.0f} 秒，寻找广播心率服务的设备…")
    found: dict[str, str] = {}

    def callback(device, adv) -> None:
        uuids: Iterable[str] = [u.lower() for u in (adv.service_uuids or [])]
        if HR_SERVICE in uuids or "180d" in uuids:
            found[device.address] = device.name or "未知设备"
            print(f"  [心率设备] {device.address}  {device.name or '未知设备'}  RSSI={adv.rssi}")

    scanner = BleakScanner(detection_callback=callback)
    await scanner.start()
    await asyncio.sleep(timeout)
    await scanner.stop()
    if not found:
        print("没有发现广播心率服务的设备。请确认手环已开启“心率广播”，且没有被手机占满连接。")


async def run(address: str, url: str) -> None:
    from bleak import BleakClient

    stop = asyncio.Event()

    def on_hr(_char, data: bytearray) -> None:
        try:
            bpm, rr = parse_hr(data)
        except Exception as exc:  # 数据畸形时忽略这一帧
            print("解析失败:", exc)
            return
        print(f"\r{bpm:3d} bpm  rr={rr if rr else '-'}   ", end="", flush=True)
        if url:
            try:
                httpx.post(f"{url.rstrip('/')}/api/hr",
                           json={"bpm": bpm, "rr": rr, "source": "ble"}, timeout=2.0)
            except Exception as exc:
                print(f"\n推送失败（服务未启动？）: {exc}")

    async with BleakClient(address) as client:
        print(f"已连接 {address}，订阅心率通知…（Ctrl+C 退出）")
        await client.start_notify(HR_MEASUREMENT, on_hr)
        try:
            await asyncio.wait_for(stop.wait(), timeout=None)
        except asyncio.CancelledError:
            pass
        finally:
            await client.stop_notify(HR_MEASUREMENT)


async def simulate(url: str, interval: float = 1.0) -> None:
    bpm = 72.0
    print("模拟心率推送中（约 72 bpm 波动），Ctrl+C 退出…")
    while True:
        target = 72 + math.sin(time.time() / 9.0) * 6 + (9 if random.random() < 0.03 else 0)
        bpm += (target - bpm) * 0.22 + (random.random() - 0.5) * 1.6
        val = int(round(bpm))
        rr = [round(60000 / val + (random.random() - 0.5) * 36, 1)]
        print(f"\r{val:3d} bpm   ", end="", flush=True)
        if url:
            try:
                httpx.post(f"{url.rstrip('/')}/api/hr",
                           json={"bpm": val, "rr": rr, "source": "模拟"}, timeout=2.0)
            except Exception as exc:
                print(f"\n推送失败（服务未启动？）: {exc}")
        await asyncio.sleep(interval)


def main() -> None:
    parser = argparse.ArgumentParser(description="BLE 心率桥接 → EmoPulse")
    parser.add_argument("--scan", action="store_true", help="扫描广播心率服务的设备")
    parser.add_argument("--address", help="设备地址，如 AA:BB:CC:DD:EE:FF")
    parser.add_argument("--simulate", action="store_true", help="模拟心率推送")
    parser.add_argument("--url", default="http://127.0.0.1:8765", help="EmoPulse 服务地址")
    parser.add_argument("--timeout", type=float, default=8.0, help="扫描时长（秒）")
    args = parser.parse_args()

    try:
        if args.scan:
            asyncio.run(scan(args.timeout))
        elif args.simulate:
            asyncio.run(simulate(args.url))
        elif args.address:
            asyncio.run(run(args.address, args.url))
        else:
            parser.print_help()
    except KeyboardInterrupt:
        print("\n已退出")


if __name__ == "__main__":
    main()
