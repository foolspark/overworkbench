// T-037 S2：三端一致案例表。期望值在 533c7cb（本期改動前）的 core/issues.js 錄下，之後不得重錄。
// expect＝對 533c7cb core LINE_RE 套 view() 的結果；parsed＝viewCore()（parseIssueLine）；issues＝parseIssues 投影成 [{ id, status }]。
// 兩條舊規則以 { source, flags } 記錄，供 AC1.1 比對共用解析器的 LINE_RE／LINE_TAIL_RE。

export const OLD_HOOK_ISSUE_RE = {"source":"^\\s*(?:[-*+]\\s*)?\\[([ xX~?-])\\]\\s*([A-Za-z][A-Za-z0-9]{0,11}-\\d{1,4})(?![\\w-])","flags":""}; // handoff-guard.cjs:29 的 ISSUE_RE
export const OLD_CORE_LINE_RE = {"source":"^\\s*(?:[-*+]\\s*)?\\[([ xX~?-])\\]\\s*([A-Za-z][A-Za-z0-9]{0,11}-\\d{1,4})(?![\\w-])\\s*(.*)$","flags":""}; // core/issues.js:32 的 LINE_RE

export const CASES = [
  {
    "name": "純 - 列點待辦",
    "line": "- [ ] AB-1 〔負責：我〕標題｜優先：高",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "AB-1",
      "text": "〔負責：我〕標題｜優先：高"
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "AB-1"
    }
  },
  {
    "name": "CRLF 結尾",
    "line": "- [x] AB-2 標題｜結論：好了\r",
    "expect": {
      "match": true,
      "status": "done",
      "id": "AB-2",
      "text": "標題｜結論：好了"
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "* 列點",
    "line": "* [~] AB-3 標題",
    "expect": {
      "match": true,
      "status": "doing",
      "id": "AB-3",
      "text": "標題"
    },
    "parsed": {
      "match": true,
      "status": "doing",
      "id": "AB-3"
    }
  },
  {
    "name": "+ 列點",
    "line": "+ [?] AB-4 標題",
    "expect": {
      "match": true,
      "status": "wait",
      "id": "AB-4",
      "text": "標題"
    },
    "parsed": {
      "match": true,
      "status": "wait",
      "id": "AB-4"
    }
  },
  {
    "name": "tab 縮排",
    "line": "\t- [ ] AB-5 縮排的標題",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "AB-5",
      "text": "縮排的標題"
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "AB-5"
    }
  },
  {
    "name": "空白縮排",
    "line": "    - [-] AB-6 取消的",
    "expect": {
      "match": true,
      "status": "cancel",
      "id": "AB-6",
      "text": "取消的"
    },
    "parsed": {
      "match": true,
      "status": "cancel",
      "id": "AB-6"
    }
  },
  {
    "name": "沒有列點",
    "line": "[ ] AB-7 沒列點",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "AB-7",
      "text": "沒列點"
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "AB-7"
    }
  },
  {
    "name": "小寫 ab-1 轉大寫",
    "line": "- [ ] ab-1 小寫編號",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "AB-1",
      "text": "小寫編號"
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "AB-1"
    }
  },
  {
    "name": "AB-12x 不算編號",
    "line": "- [ ] AB-12x 不是編號",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "AB-12-3 不算編號",
    "line": "- [ ] AB-12-3 後面接連字號",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "五位數編號超過四位",
    "line": "- [ ] AB-12345 五位數",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "前綴 12 字",
    "line": "- [ ] Abcdefghijkl-1 十二字前綴",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "ABCDEFGHIJKL-1",
      "text": "十二字前綴"
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "ABCDEFGHIJKL-1"
    }
  },
  {
    "name": "前綴 13 字不算",
    "line": "- [ ] Abcdefghijklm-1 十三字前綴",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "狀態 todo",
    "line": "- [ ] ST-1 待辦",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "ST-1",
      "text": "待辦"
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "ST-1"
    }
  },
  {
    "name": "狀態 doing",
    "line": "- [~] ST-2 進行中",
    "expect": {
      "match": true,
      "status": "doing",
      "id": "ST-2",
      "text": "進行中"
    },
    "parsed": {
      "match": true,
      "status": "doing",
      "id": "ST-2"
    }
  },
  {
    "name": "狀態 wait",
    "line": "- [?] ST-3 等待",
    "expect": {
      "match": true,
      "status": "wait",
      "id": "ST-3",
      "text": "等待"
    },
    "parsed": {
      "match": true,
      "status": "wait",
      "id": "ST-3"
    }
  },
  {
    "name": "狀態 done 小寫 x",
    "line": "- [x] ST-4 完成",
    "expect": {
      "match": true,
      "status": "done",
      "id": "ST-4",
      "text": "完成"
    },
    "parsed": {
      "match": true,
      "status": "done",
      "id": "ST-4"
    }
  },
  {
    "name": "狀態 done 大寫 X",
    "line": "- [X] ST-5 完成大寫",
    "expect": {
      "match": true,
      "status": "done",
      "id": "ST-5",
      "text": "完成大寫"
    },
    "parsed": {
      "match": true,
      "status": "done",
      "id": "ST-5"
    }
  },
  {
    "name": "狀態 cancel",
    "line": "- [-] ST-6 取消",
    "expect": {
      "match": true,
      "status": "cancel",
      "id": "ST-6",
      "text": "取消"
    },
    "parsed": {
      "match": true,
      "status": "cancel",
      "id": "ST-6"
    }
  },
  {
    "name": "非法狀態符號",
    "line": "- [y] ST-7 不認得",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "編號後無文字",
    "line": "- [ ] ST-8",
    "expect": {
      "match": true,
      "status": "todo",
      "id": "ST-8",
      "text": ""
    },
    "parsed": {
      "match": true,
      "status": "todo",
      "id": "ST-8"
    }
  },
  {
    "name": "不是待辦行",
    "line": "一般文字 [ ] AB-1",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "空字串",
    "line": "",
    "expect": {
      "match": false
    },
    "parsed": {
      "match": false
    }
  },
  {
    "name": "同 id 多行以最後一行為準",
    "lines": [
      "- [ ] DUP-1 第一行",
      "- [~] DUP-2 另一條",
      "- [x] DUP-1 第二行｜結論：收尾"
    ],
    "issues": [
      {
        "id": "DUP-1",
        "status": "done"
      },
      {
        "id": "DUP-2",
        "status": "doing"
      }
    ]
  }
];
