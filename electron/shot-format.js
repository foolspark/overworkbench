// CC_BOOT_SHOT 的輸出格式（T-006 S7）：不引用 electron，node 測試直接載入。
// CC_BOOT_SHOT_JPEG=<品質 1～100> 時輸出 jpg（品質無效用 60）；同時有有效的 CC_BOOT_SHOT_WIDTH 才縮到那個寬度。
// 沒設、空字串、只設寬度時照舊輸出原尺寸 png。
const posInt = (s) => (/^\d+$/.test(s) && Number(s) > 0 ? Number(s) : null);

export function shotOptions(env) {
  const q = env.CC_BOOT_SHOT_JPEG;
  if (q === undefined || q === '') return { ext: 'png', quality: null, width: null };
  const n = posInt(q);
  return { ext: 'jpg', quality: n && n <= 100 ? n : 60, width: posInt(env.CC_BOOT_SHOT_WIDTH ?? '') };
}
