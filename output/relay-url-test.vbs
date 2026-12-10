If WScript.Arguments.Count < 1 Then WScript.Quit 0
Dim link: link = WScript.Arguments(0)
If LCase(Left(link, 8)) <> "relay://" Or InStr(link, """") > 0 Then WScript.Quit 0
CreateObject("WScript.Shell").Run """C:\workspace\agent-session-chain\dist\relay.exe"" open-url """ & link & """", 0, False
