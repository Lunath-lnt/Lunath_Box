  (function(){
    /* 版本徽标动态化: 跟随更新日志最新版, 加载失败保持页面内硬编码回退值 */
    fetch('/api/releases/latest').then(function(r){return r.ok?r.json():null;}).catch(function(){return null;}).then(function(rel){
      var v=(rel&&rel.tag_name)?String(rel.tag_name).replace(/^v/,''):'';
      if(!v)return;
      var chips=document.querySelectorAll('.hero-kicker,.cta-desc');
      chips.forEach(function(el){
        el.innerHTML=el.innerHTML.replace(/v\d+\.\d+\.\d+/g,'v'+v);
      });
    });
    fetch('/config/site.json').then(function(r){return r.json();}).then(function(c){
      if(!c)return;
      if(c.home_background_url){document.body.style.setProperty('--lunath-home-bg', 'url("'+c.home_background_url+'")');document.body.classList.add('managed-home-background');}
      document.querySelectorAll('[data-slot]').forEach(function(el){
        var k=el.getAttribute('data-slot');var u=c[k];
        if(u){var im=el.querySelector('.slot-img');if(im){im.src=u;el.classList.add('has-img');}}
      });
      function set(id,v){var e=document.getElementById(id);if(e&&v)e.textContent=v;}
      set('author-name',c.author_name);set('author-role',c.author_role);set('author-desc',c.author_desc);
      var av=document.getElementById('author-avatar');if(av&&c.author_avatar){av.src=c.author_avatar;av.style.display='block';}
      var ic=document.getElementById('icp-line');if(ic){if(c.icp){ic.textContent=c.icp;ic.style.display='';}}
      /* 主页板块自定义：home_sections 中显式为 false 的板块隐藏 */
      if(c.home_sections){
        document.querySelectorAll('[data-home-section]').forEach(function(el){
          var k=el.getAttribute('data-home-section');
          if(c.home_sections[k]===false)el.style.display='none';
        });
      }
    }).catch(function(){});
  })();
