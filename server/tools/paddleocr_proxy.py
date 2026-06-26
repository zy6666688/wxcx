#!/usr/bin/env python3
"""Local PaddleOCR proxy for business-license OCR.

POST /ocr
{
  "imageBase64": "...",
  "mimeType": "image/jpeg"
}
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


OCR = None


def model_dirs() -> dict[str, str]:
    root = os.environ.get("PADDLEOCR_MODEL_ROOT")
    if not root:
        return {}
    base = Path(root)
    dirs = {
        "det_model_dir": base / "det" / "ch" / "ch_PP-OCRv4_det_infer",
        "rec_model_dir": base / "rec" / "ch" / "ch_PP-OCRv4_rec_infer",
        "cls_model_dir": base / "cls" / "ch_ppocr_mobile_v2.0_cls_infer",
    }
    missing = [str(path) for path in dirs.values() if not path.exists()]
    if missing:
        raise RuntimeError("PaddleOCR model files are missing: " + "; ".join(missing))
    return {key: str(path) for key, path in dirs.items()}


def json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def get_ocr():
    global OCR
    if OCR is None:
        from paddleocr import PaddleOCR
        OCR = PaddleOCR(use_angle_cls=True, lang="ch", show_log=False, **model_dirs())
    return OCR


def clean_base64(value: str) -> bytes:
    raw = str(value or "").strip()
    if "," in raw and raw.startswith("data:"):
        raw = raw.split(",", 1)[1]
    return base64.b64decode(raw, validate=True)


def flatten_ocr_lines(result) -> list[tuple[str, float]]:
    lines: list[tuple[str, float]] = []

    def walk(node):
        if not isinstance(node, (list, tuple)):
            return
        if len(node) >= 2 and isinstance(node[1], (list, tuple)) and len(node[1]) >= 2:
            text, score = node[1][0], node[1][1]
            if isinstance(text, str):
                try:
                    lines.append((text.strip(), float(score)))
                except (TypeError, ValueError):
                    lines.append((text.strip(), 0.0))
                return
        for child in node:
            walk(child)

    walk(result)
    return [(text, score) for text, score in lines if text]


def after_label(lines: list[str], labels: tuple[str, ...]) -> str:
    for index, line in enumerate(lines):
        compact = re.sub(r"\s+", "", line)
        for label in labels:
            if label not in compact:
                continue
            value = compact.split(label, 1)[1].lstrip(":：")
            if value:
                return value
            if index + 1 < len(lines):
                return lines[index + 1].strip()
    return ""


def extract_company(lines_with_scores: list[tuple[str, float]]) -> dict:
    lines = [text for text, _ in lines_with_scores]
    joined = "\n".join(lines)
    compact = re.sub(r"\s+", "", joined)

    code_match = re.search(r"[0-9A-Z]{18}", compact, re.I)
    tax_number = code_match.group(0).upper() if code_match else ""

    name = after_label(lines, ("名称", "企业名称", "注册名称"))
    if not name:
        for line in lines:
            if re.search(r"(公司|厂|店|中心|合作社|事务所)", line) and not re.search(r"登记|机关|住所|地址", line):
                name = line.strip()
                break

    address = after_label(lines, ("住所", "营业场所", "经营场所", "地址"))
    if not address:
        for line in lines:
            if re.search(r"(省|市|区|县|镇|路|街|号)", line) and not re.search(r"名称|统一社会信用代码", line):
                address = line.strip()
                break

    confidence = 0.0
    if lines_with_scores:
        confidence = round(sum(score for _, score in lines_with_scores) / len(lines_with_scores), 4)

    return {
        "company": {
            "name": name,
            "companyName": name,
            "taxNumber": tax_number,
            "address": address,
        },
        "confidence": confidence,
        "provider": "paddleocr-local",
        "rawText": joined,
    }


def recognize(image_base64: str, mime_type: str) -> dict:
    suffix = ".png" if "png" in str(mime_type).lower() else ".jpg"
    image_bytes = clean_base64(image_base64)
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(image_bytes)
        tmp_path = Path(tmp.name)
    try:
        result = get_ocr().ocr(str(tmp_path), cls=True)
        return extract_company(flatten_ocr_lines(result))
    finally:
        tmp_path.unlink(missing_ok=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "PaddleOCRProxy/1.0"

    def do_GET(self) -> None:
        if self.path == "/health":
            json_response(self, 200, {"ok": True, "provider": "paddleocr-local"})
            return
        json_response(self, 404, {"message": "not found"})

    def do_POST(self) -> None:
        if self.path != "/ocr":
            json_response(self, 404, {"message": "not found"})
            return

        api_key = os.environ.get("OCR_PROXY_API_KEY", "")
        if api_key:
            auth = self.headers.get("Authorization", "")
            if auth != f"Bearer {api_key}":
                json_response(self, 401, {"message": "invalid api key"})
                return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not payload.get("imageBase64"):
                json_response(self, 400, {"message": "imageBase64 is required"})
                return
            json_response(self, 200, recognize(payload["imageBase64"], payload.get("mimeType", "image/jpeg")))
        except Exception as exc:  # pragma: no cover - exercised manually with real OCR models
            json_response(self, 500, {"message": str(exc)})

    def log_message(self, fmt: str, *args) -> None:
        print("%s - %s" % (self.address_string(), fmt % args))


def self_test() -> None:
    parsed = extract_company([
        ("营业执照", 0.99),
        ("名称 苏州衡玻包装有限公司", 0.98),
        ("统一社会信用代码 91320594MA21ABCD12", 0.97),
        ("住所 苏州市工业园区测试路1号", 0.96),
    ])
    assert parsed["company"]["name"] == "苏州衡玻包装有限公司"
    assert parsed["company"]["taxNumber"] == "91320594MA21ABCD12"
    assert parsed["company"]["address"] == "苏州市工业园区测试路1号"
    print("paddleocr proxy self-test passed")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default=os.environ.get("OCR_PROXY_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("OCR_PROXY_PORT", "8791")))
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"PaddleOCR proxy listening on http://{args.host}:{args.port}/ocr")
    print("Set OCR_PROVIDER=remote, OCR_ENDPOINT to this URL, and OCR_API_KEY to OCR_PROXY_API_KEY.")
    server.serve_forever()


if __name__ == "__main__":
    main()
