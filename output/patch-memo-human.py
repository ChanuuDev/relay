import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/output/human.ts')
P.rep('''    skills?: { host: string; path: string; status: string; detail?: string }[];
    skill?: string; targets?: { host: string; path: string; status: string; detail?: string }[];''',
'''    // install-hooks는 설치한 스킬 사본(객체)을, install-skills는 설치한 스킬 이름(문자열)을 skills에 담는다.
    skills?: Array<{ host: string; path: string; status: string; detail?: string } | string>;
    targets?: { skill?: string; host: string; path: string; status: string; detail?: string }[];''')
P.rep('''  if (data.targets && data.skill) {
    return plain([
      `스킬  ${data.skill}`,''', '''  if (data.targets && data.skills?.every(skill => typeof skill === "string")) {
    return plain([
      `스킬  ${data.skills.join(", ")}`,''')
P.rep('''      ...((data.skills ?? []).map(item => row(`${item.host} 스킬`, item.status, item.path, item.detail, SKILL_STATUS))),''',
'''      ...((data.skills ?? []).flatMap(item => typeof item === "string" ? [] : [row(`${item.host} 스킬`, item.status, item.path, item.detail, SKILL_STATUS)])),''')
P.save()
