; 系统层标识恒为 MusicPlayer，与品牌层（青焰音乐日记或 --app-name / branding.json 自定义名）严格分离；
; 构建脚本不得以 --app-name 覆盖 productName / executableName，避免自定义品牌导致文件关联、
; 默认应用列表与卸载项错乱。
; 自定义安装目录：$PROGRAMFILES64\MusicPlayer（一层到底）
; 覆盖 electron-builder 默认的 $PROGRAMFILES64\<productName> 推导

; 安装目录与注册表键都必须在区段级设置，不能在 Function 内
InstallDir "$PROGRAMFILES64\\MusicPlayer"
InstallDirRegKey HKCU "Software\MusicPlayer" "InstallLocation"

!macro preInit
  SetRegView 64
!macroend

; 安装完成后注册到 RegisteredApplications（让 Windows 默认应用列表识别本应用）
!macro customInstall
  ; HKLM\SOFTWARE\RegisteredApplications\MusicPlayer = ProgID 路径
  WriteRegStr HKLM "Software\RegisteredApplications" "MusicPlayer" "Software\MusicPlayer\Capabilities"

  ; 写入应用能力声明（名称/描述/默认图标）
  ; 系统层用通用名 MusicPlayer，不暴露品牌
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities" "ApplicationName" "MusicPlayer"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities" "ApplicationDescription" "MusicPlayer - 桌面音频播放器"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities" "DefaultIcon" "$INSTDIR\MusicPlayer.exe,0"

  ; 注册支持的文件类型（与 package.json fileAssociations 对齐，含 .lrc 歌词）
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".mp3" "MP3 Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".flac" "FLAC Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".wav" "WAV Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".ogg" "OGG Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".m4a" "M4A Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".aac" "AAC Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".wma" "WMA Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".opus" "Opus Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".ape" "APE Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".dsf" "DSF Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".dff" "DFF Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".aiff" "AIFF Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".alac" "ALAC Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".mka" "MKA Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".m4b" "M4B Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".aif" "AIF Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".aifc" "AIFC Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".oga" "OGA Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".wv" "WV Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".tak" "TAK Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".tta" "TTA Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".mpc" "MPC Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".caf" "CAF Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".ac3" "AC3 Audio"
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".dts" "DTS Audio"
  ; .lrc 保留在能力清单：方便用户在默认应用设置里直接关联歌词文件
  WriteRegStr HKLM "Software\MusicPlayer\Capabilities\FileAssociations" ".lrc" "LRC Lyrics"
!macroend
