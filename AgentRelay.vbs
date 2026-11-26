Option Explicit

Dim fso, shell, rootDir, serverDist, webDist, dataDir, cmd

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverDist = fso.BuildPath(rootDir, "packages\server\dist\index.js")
webDist = fso.BuildPath(rootDir, "packages\web\dist\index.html")
dataDir = fso.BuildPath(rootDir, "data")

If Not fso.FileExists(serverDist) Or Not fso.FileExists(webDist) Then
  shell.CurrentDirectory = rootDir
  shell.Run "cmd.exe /c """ & fso.BuildPath(rootDir, "start.bat") & """", 1, False
  WScript.Quit 0
End If

If Not fso.FolderExists(dataDir) Then
  fso.CreateFolder dataDir
End If

shell.CurrentDirectory = rootDir
cmd = "cmd.exe /c node ""packages\server\dist\index.js"" --app-window --auto-exit-on-close >> ""data\server.log"" 2>&1"
shell.Run cmd, 0, False
