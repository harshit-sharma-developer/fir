const bcrypt = require('bcryptjs');
const User = require('../Models/user');
const { sendOtpMail } = require('../Utils/otp');
const { user_token } = require('../Utils/token');
require('dotenv').config();

const { GraphQLUpload } = require('graphql-upload');
const Post = require('../Models/Post');
const Video = require('../Models/Video');
const Notification = require('../Models/Notification');
const FollowRequest = require('../Models/FollowRequest'); // Import new model
const { uploadToCloudinary } = require('../Utils/cloudinary');

const otpStore = {};

// Auto-clean expired OTPs
setInterval(() => {
  const now = new Date();
  Object.keys(otpStore).forEach(email => {
    if (otpStore[email].expiry < now) delete otpStore[email];
  });
}, 5 * 60 * 1000);

const resolvers = {
  Upload: GraphQLUpload,

   Query: {
    users: async () =>
      await User.find().select('id name username email phone profileImage bio createTime isOnline lastActive'),

      getMe: async (_, args, { user }) => {
        try {
          if (!user) {
            throw new Error('Authentication required');
          }

          const currentUser = await User.findOne({ _id: user.id })
            .populate('posts')
            .populate('followers')
            .populate('following');
          
          console.log(`🔍 getMe for user ${currentUser.name}:`);
          console.log(`👥 Following count: ${currentUser.following?.length || 0}`);
          console.log(`👥 Following users:`, currentUser.following?.map(f => ({ id: f._id, name: f.name })) || []);
          
          return currentUser;
        } catch(error) {
          console.log('Error in getMe:', error);
          throw error;
        }
      
      },
  
   getAllPosts: async (_, { userId }, context) => {
  try {
    // ✅ Get only posts (not videos from Video schema)
    const posts = await Post.find()
      .sort({ createdAt: -1 })
      .populate("createdBy", "id name username profileImage")
      .populate("likes.user", "id name username profileImage")
      .populate("comments.user", "id name username profileImage")
      .populate("comments.likes.user", "id name username profileImage")
      .populate("comments.replies.user", "id name username profileImage")
      .populate("comments.replies.likes.user", "id name username profileImage");

    // ✅ Add isVideo flag to posts based on whether they have videoUrl
    // If viewer present, filter blocked relations server-side
    const viewerId = context?.user?.id || userId || null;

    const postsFiltered = await (async () => {
      if (!viewerId) return posts;

      const viewer = await User.findById(viewerId).select('blocked');
      const viewerBlockedSet = new Set((viewer?.blocked || []).map(id => id.toString()));

      const creatorIds = [...new Set(posts.map(p => (p.createdBy?._id || p.createdBy).toString()))];
      const blockedViewerBy = await User.find({ _id: { $in: creatorIds }, blocked: viewerId }).select('_id');
      const blockedViewerBySet = new Set(blockedViewerBy.map(u => u._id.toString()));

      // --- START: Private Account Logic for Posts ---
      const ownerId = userId || context?.user?.id; // Assuming userId or context.user.id refers to the owner of the posts
      if (ownerId) {
        const owner = await User.findById(ownerId).select('isPrivate followers');
        if (owner?.isPrivate) {
          const ownerFollowerIds = new Set((owner?.followers || []).map(f => f.toString()));
          // If the viewer is not the owner and not a follower, return empty posts
          if (viewerId !== ownerId && !ownerFollowerIds.has(viewerId)) {
            return [];
          }
        }
      }
      // --- END: Private Account Logic for Posts ---

      return posts.filter(p => {
        const creatorId = (p.createdBy?._id || p.createdBy)?.toString();
        if (!creatorId) return true;
        if (viewerBlockedSet.has(creatorId)) return false; // viewer blocked creator
        if (blockedViewerBySet.has(creatorId)) return false; // creator blocked viewer
        return true;
      });
    })();

    const postsWithFlag = postsFiltered.map(post => ({
      ...post._doc,
      id: post._id,
      isVideo: !!post.videoUrl // true if post has video, false otherwise
    }));

    return postsWithFlag;
  } catch (error) {
    console.error('getAllPosts error:', error);
    throw new Error('Failed to fetch posts');
  }
},

// user notifications code 


getUserNotifications: async (_, { userId }) => {
  try {
    const notifications = await Notification.find({ recipient: userId })
      .populate('sender', 'id name username profileImage')
      .populate('post', 'id caption imageUrl videoUrl')
      .sort({ createdAt: -1 })
      .limit(50);

    return notifications.map(notification => {
      const notificationObj = {
        ...notification._doc,
        id: notification._id.toString(),
        recipient: {
          ...notification.recipient,
          id: notification.recipient._id.toString()
        }
      };

      // Convert sender IDs
      if (notification.sender) {
        notificationObj.sender = {
          ...notification.sender._doc,
          id: notification.sender._id.toString()
        };
      }

      // Convert post IDs
      if (notification.post) {
        notificationObj.post = {
          ...notification.post._doc,
          id: notification.post._id.toString()
        };
      }

      // Convert commentId if it exists
      if (notification.commentId) {
        notificationObj.commentId = notification.commentId.toString();
      }

      return notificationObj;
    });
  } catch (error) {
    console.error('getUserNotifications error:', error);
    throw new Error('Failed to fetch notifications');
  }
},

// Get unread notifications count
getUnreadNotificationsCount: async (_, { userId }) => {
  try {
    const user = await User.findById(userId);
    return user ? user.unreadNotifications : 0;
  } catch (error) {
    console.error('getUnreadNotificationsCount error:', error);
    throw new Error('Failed to get unread count');
  }
},

// Get comment details with likes and replies
getCommentDetails: async (_, { postId, commentId }) => {
  try {
    const post = await Post.findById(postId)
      .populate("comments.user", "id name username profileImage")
      .populate("comments.likes.user", "id name username profileImage")
      .populate("comments.replies.user", "id name username profileImage")
      .populate("comments.replies.likes.user", "id name username profileImage");

    if (!post) throw new Error("Post not found");

    const comment = post.comments.id(commentId);
    if (!comment) throw new Error("Comment not found");

    // Convert all IDs to strings
    const commentObj = {
      ...comment._doc,
      id: comment._id.toString(),
      user: {
        ...comment.user._doc,
        id: comment.user._id.toString()
      },
      likes: comment.likes.map(like => ({
        ...like._doc,
        id: like._id.toString(),
        user: {
          ...like.user._doc,
          id: like.user._id.toString()
        }
      })),
      replies: comment.replies.map(reply => ({
        ...reply._doc,
        id: reply._id.toString(),
        user: {
          ...reply.user._doc,
          id: reply.user._id.toString()
        },
        likes: reply.likes.map(replyLike => ({
          ...replyLike._doc,
          id: replyLike._id.toString(),
          user: {
            ...replyLike.user._doc,
            id: replyLike.user._id.toString()
          }
        }))
      }))
    };

    return commentObj;
  } catch (error) {
    console.error('getCommentDetails error:', error);
    throw new Error('Failed to get comment details');
  }
}, // end code here




    searchUsers: async (_, { username }, context) => {
      try {
        const users = await User.find({
          $or: [
            { name: { $regex: username, $options: 'i' } },
            { username: { $regex: username, $options: 'i' } }
          ]
        })
          .select('id name username email phone profileImage bio createTime followers following posts')
          .populate('followers', 'id name')
          .populate('following', 'id name')
          .populate({
            path: 'posts',
            select: 'id caption imageUrl createdAt likes comments',
            populate: [
              {
                path: 'likes.user',
                select: 'id name username profileImage'
              },
              {
                path: 'comments.user',
                select: 'id name username profileImage'
              }
            ]
          })
          .limit(10);

        // Server-side block filtering
        const viewerId = context?.user?.id || null;
        if (!viewerId) return users;

        const viewer = await User.findById(viewerId).select('blocked');
        const viewerBlockedSet = new Set((viewer?.blocked || []).map(id => id.toString()));
        const candidateIds = users.map(u => u._id.toString());
        const blockedViewerBy = await User.find({ _id: { $in: candidateIds }, blocked: viewerId }).select('_id');
        const blockedViewerBySet = new Set(blockedViewerBy.map(u => u._id.toString()));

        const filtered = users.filter(u => {
          const id = u._id.toString();
          if (viewerBlockedSet.has(id)) return false;
          if (blockedViewerBySet.has(id)) return false;
          return true;
        });
        return filtered;
      } catch (error) {
        console.error('Search users error:', error);
        throw new Error('Failed to search users');
      }
    },

   

    suggestedUsers: async (_, { userId }, context) => {
      try {
        const currentUser = await User.findById(userId).populate("following");
        if (!currentUser) throw new Error("User not found");

        const userFollowings = currentUser.following.map(u => u._id.toString());
        const potentialSuggestionsMap = {};

        for (let followedUserId of userFollowings) {
          const followedUser = await User.findById(followedUserId).populate("following");
          if (!followedUser) continue;

          followedUser.following.forEach(targetUser => {
            const id = targetUser._id.toString();
            if (
              id !== userId &&
              !userFollowings.includes(id) &&
              id !== currentUser._id.toString()
            ) {
              potentialSuggestionsMap[id] = (potentialSuggestionsMap[id] || 0) + 1;
            }
          });
        }

        const suggestedUserIdsWithScore = Object.entries(potentialSuggestionsMap)
          .sort((a, b) => b[1] - a[1]) // sort by mutual count
          .map(([id, score]) => ({ id, score }));

        // If suggestions exist
        if (suggestedUserIdsWithScore.length > 0) {
          // Fetch full user data and attach score
          const users = await User.find({
            _id: { $in: suggestedUserIdsWithScore.map(u => u.id) }
          })
          .populate('followers', 'id name')
          .populate('following', 'id name')
          .populate({
            path: 'posts',
            select: 'id caption imageUrl createdAt likes comments',
            populate: [
              {
                path: 'likes.user',
                select: 'id name username profileImage'
              },
              {
                path: 'comments.user',
                select: 'id name username profileImage'
              }
            ]
          });

          // Attach score and id to each user
          const usersWithScore = users.map(user => {
            const scoreObj = suggestedUserIdsWithScore.find(u => u.id === user._id.toString());
            return {
              ...user._doc,
              id: user._id.toString(), // ✅ Required fix
              suggestionScore: scoreObj ? scoreObj.score : 0
            };
          });

          let suggestions = usersWithScore.sort((a, b) => b.suggestionScore - a.suggestionScore);
          // Filter blocked relations server-side
          const viewerId = context?.user?.id || userId;
          if (viewerId) {
            const viewer = await User.findById(viewerId).select('blocked');
            const viewerBlockedSet = new Set((viewer?.blocked || []).map(id => id.toString()));
            const candidateIds = suggestions.map(u => u._id?.toString?.() || u.id?.toString?.() || u.id);
            const blockedViewerBy = await User.find({ _id: { $in: candidateIds }, blocked: viewerId }).select('_id');
            const blockedViewerBySet = new Set(blockedViewerBy.map(u => u._id.toString()));
            suggestions = suggestions.filter(u => {
              const id = (u._id?.toString?.() || u.id?.toString?.() || u.id).toString();
              if (viewerBlockedSet.has(id)) return false;
              if (blockedViewerBySet.has(id)) return false;
              return true;
            });
          }
          return suggestions;
        }

        const fallbackUsers = await User.find({
          _id: { $nin: [...userFollowings, currentUser._id] }
        })
        .populate('followers', 'id name')
        .populate('following', 'id name')
        .populate({
          path: 'posts',
          select: 'id caption imageUrl createdAt likes comments',
          populate: [
            {
              path: 'likes.user',
              select: 'id name username profileImage'
            },
            {
              path: 'comments.user',
              select: 'id name username profileImage'
            }
          ]
        })
        .limit(5);
        console.log(fallbackUsers);

        // ✅ Add id here too, and filter blocked relations
        let fallback = fallbackUsers.map(u => ({
          ...u._doc,
          id: u._id.toString(),
          suggestionScore: 0
        }));
        const viewerId = context?.user?.id || userId;
        if (viewerId) {
          const viewer = await User.findById(viewerId).select('blocked');
          const viewerBlockedSet = new Set((viewer?.blocked || []).map(id => id.toString()));
          const candidateIds = fallback.map(u => u.id);
          const blockedViewerBy = await User.find({ _id: { $in: candidateIds }, blocked: viewerId }).select('_id');
          const blockedViewerBySet = new Set(blockedViewerBy.map(u => u._id.toString()));
          fallback = fallback.filter(u => !viewerBlockedSet.has(u.id) && !blockedViewerBySet.has(u.id));
        }
        return fallback;

        
      } catch (err) {
        console.error('suggestedUsers resolver error:', err);
        throw err;
      }
    },
    getFollowRequests: async (_, { userId }) => {
      try {
        const followRequests = await FollowRequest.find({ recipient: userId, status: 'pending' })
          .populate('requester', 'id name username profileImage');
        return followRequests;
      } catch (error) {
        console.error('getFollowRequests error:', error);
        throw new Error('Failed to fetch follow requests');
      }
    },
    getUserInformation: async (_, { id }, context) => {
      const user = await User.findById(id);
      if (!user) throw new Error("User not found");
      // Block check
      const viewerId = context?.user?.id;
      if (viewerId) {
        const viewer = await User.findById(viewerId).select('blocked');
        if (viewer?.blocked?.map(b=>b.toString()).includes(id) || user.blocked?.map(b=>b.toString()).includes(viewerId)) {
          throw new Error("You are not allowed to view this profile");
        }
      }
      return user;
    },
  },

  Mutation: {
    requestOtp: async (_, { name, username, email, password, phone }) => {
      if (await User.findOne({ email })) throw new Error('User with this email already exists');
      if (await User.findOne({ username })) throw new Error('Username already taken');

      const otp = Math.floor(100000 + Math.random() * 900000);
      await sendOtpMail(email, otp);

      otpStore[email] = {
        otp,
        name,
        username,
        email,
        password,
        phone,
        expiry: new Date(Date.now() + 2 * 60 * 1000),
      };

      return { email, otp, otpExpiryTime: otpStore[email].expiry };
    },

    registerUser: async (_, { email, otp }, { res }) => {
      const entry = otpStore[email];
      if (!entry) throw new Error('No OTP requested');
      if (new Date() > entry.expiry) throw new Error('OTP expired');
      if (parseInt(otp) !== entry.otp) throw new Error('OTP not matched');
      if (await User.findOne({ email: entry.email })) throw new Error('User already exists');

      const user = new User({
        name: entry.name,
        username: entry.username,
        email: entry.email,
        password: await bcrypt.hash(entry.password, 10),
        phone: entry.phone,
        otp: entry.otp,
        createTime: new Date(),
        otpExpiryTime: entry.expiry,
      });

      await user.save();
      delete otpStore[email];

      const token = user_token(user);
      res.cookie("token", token);

      return user;
    },

    login: async (_, { email, password }, { res }) => {
      const user = await User.findOne({ email });
      if (!user) throw new Error('User not found');
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) throw new Error('Invalid credentials');

      const token = user_token(user);
      res.cookie("token", token);
      return user;
    },

    logout: async (_, __, { res }) => {
      res.clearCookie("token");
      return "User logged out successfully";
    },

    changePassword: async (_, { email, oldPassword, newPassword }) => {
      const user = await User.findOne({ email });
      if (!user) throw new Error('User not found');
      const isMatch = await bcrypt.compare(oldPassword, user.password);
      if (!isMatch) throw new Error('Old password incorrect');

      user.password = await bcrypt.hash(newPassword, 6);
      await user.save();
      return 'Password updated successfully';
    },

    createPost: async (_, { id, caption, image, video, thumbnail }) => {
      let imageUrl = null;
      let videoUrl = null;
      let thumbnailUrl = null;
      
      if (image) {
        imageUrl = await uploadToCloudinary(image, 'image');
      }

      if (video) {
        if (video.size > 300 * 1024 * 1024) {
          throw new Error("Video should be under 300MB");
        }
        const videoResponse = await uploadToCloudinary(video, 'video');
        // Extract just the URL from the response object
        videoUrl = videoResponse.url;
      }

      // Handle thumbnail for video posts
      if (thumbnail) {
        thumbnailUrl = await uploadToCloudinary(thumbnail, 'image');
      }

      if (!imageUrl && !videoUrl) {
        throw new Error('Either image or video must be provided');
      }
      
      const post = await Post.create({ 
        caption, 
        imageUrl, 
        videoUrl, 
        thumbnailUrl, 
        createdBy: id 
      });
      await User.findByIdAndUpdate(id, { $push: { posts: post._id } });
      return post;
    },
    
    DeletePost: async (_, { id}) => {      
      const deletePost = await Post.findByIdAndDelete(id);

if (deletePost) {
  const user = await User.findById(deletePost.createdBy);
  

  if (user) {
    user.posts = user.posts.filter(
      postId => postId.toString() !== deletePost._id.toString()
    );

    await user.save(); // 🔥 Ye important hai
  }
}
      return "DeletePost Successfully..."
    },

     CommentPost : async (_, { userId, postId, text }, context) => {
  if (!userId || !postId || !text.trim()) {
    throw new Error("Missing fields");
  }

  // 1. Create new comment
  const newComment = {
    user: userId,
    text,
    commentedAt: new Date(),
  };

  // 2. Find post and push comment
  const post = await Post.findById(postId).populate('createdBy', 'id name username');
  if (!post) throw new Error("Post not found");

  // Block guards
  const [actorForComment, ownerForComment] = await Promise.all([
    User.findById(userId).select('blocked'),
    User.findById(post.createdBy._id).select('blocked'),
  ]);
  const actorBlockedSetForComment = new Set((actorForComment?.blocked || []).map(id => id.toString()));
  const ownerBlockedSetForComment = new Set((ownerForComment?.blocked || []).map(id => id.toString()));
  if (actorBlockedSetForComment.has(post.createdBy._id.toString()) || ownerBlockedSetForComment.has(userId)) {
    throw new Error('Action not allowed');
  }

  post.comments.push(newComment);
  await post.save();

  // Get the created comment ID
  const createdComment = post.comments[post.comments.length - 1];

  // 🔔 Create notification for post owner (if not commenting on own post)
  if (post.createdBy._id.toString() !== userId) {
    try {
      const notification = new Notification({
        recipient: post.createdBy._id,
        sender: userId,
        type: 'comment',
        message: 'commented on your post',
        post: postId,
        commentId: createdComment._id,
        commentText: text
      });
      await notification.save();
      
      // Get populated notification data
      const populatedNotification = await Notification.findById(notification._id)
        .populate('sender', 'id name username profileImage')
        .populate('post', 'id caption imageUrl videoUrl');

      console.log('🔔 Comment notification created:', populatedNotification);

      // 🚀 EMIT REAL-TIME NOTIFICATION
      const io = context.req?.app?.get('io');
      if (io) {
        const recipientId = post.createdBy._id.toString();
        console.log('🚀 Emitting comment notification to user:', recipientId);
        
        io.to(recipientId).emit('newNotification', {
          id: populatedNotification._id.toString(),
          type: 'comment',
          sender: {
            id: populatedNotification.sender._id.toString(),
            name: populatedNotification.sender.name,
            username: populatedNotification.sender.username,
            profileImage: populatedNotification.sender.profileImage
          },
          post: {
            id: populatedNotification.post._id.toString(),
            caption: populatedNotification.post.caption
          },
          commentId: createdComment._id.toString(),
          commentText: text.trim(),
          createdAt: populatedNotification.createdAt.toISOString(),
          isRead: false
        });
        
        console.log('✅ Comment notification emitted successfully');
      } else {
        console.log('❌ Socket.io not available for comment notification');
      }
      
      // Increment unread count for recipient
      await User.findByIdAndUpdate(post.createdBy._id, {
        $inc: { unreadNotifications: 1 }
      });
    } catch (notificationError) {
      console.error('Error creating comment notification:', notificationError);
    }
  }

  // await post.populate("comments.user");

  return post.comments;
},

    LikePost: async (_, { userId, postId }, context) => {
   
  if (!userId || !postId) {
    throw new Error("userId and postId are required");
  }

  try {
    const post = await Post.findById(postId).populate('createdBy', 'id name username');

    if (!post) {
      throw new Error("Post not found");
    }

    // Block guards: either side blocked => disallow
    const [actor, owner] = await Promise.all([
      User.findById(userId).select('blocked'),
      User.findById(post.createdBy._id).select('blocked'),
    ]);
    const actorBlockedSet = new Set((actor?.blocked || []).map(id => id.toString()));
    const ownerBlockedSet = new Set((owner?.blocked || []).map(id => id.toString()));
    if (actorBlockedSet.has(post.createdBy._id.toString()) || ownerBlockedSet.has(userId)) {
      throw new Error('Action not allowed');
    }

    const alreadyLiked = post.likes.some(like => like.user.toString() === userId);

    if (alreadyLiked) {
    // user unlike kar rha hai
      post.likes = post.likes.filter(like => like.user.toString() !== userId);
    } else {
      post.likes.push({ user: userId, likedAt: new Date() });
      
      // 🔔 Create notification for post owner (if not liking own post)
      if (post.createdBy._id.toString() !== userId) {
        try {
          const notification = new Notification({
            recipient: post.createdBy._id,
            sender: userId,
            type: 'like',
            message: 'liked your post',
            post: postId
          });
          await notification.save();
          
          // Get populated notification data
          const populatedNotification = await Notification.findById(notification._id)
            .populate('sender', 'id name username profileImage')
            .populate('post', 'id caption imageUrl videoUrl');

          console.log('🔔 Like notification created:', populatedNotification);

          // 🚀 EMIT REAL-TIME NOTIFICATION
          const io = context.req?.app?.get('io');
          if (io) {
            const recipientId = post.createdBy._id.toString();
            console.log('🚀 Emitting like notification to user:', recipientId);
            
            io.to(recipientId).emit('newNotification', {
              id: populatedNotification._id.toString(),
              type: 'like',
              sender: {
                id: populatedNotification.sender._id.toString(),
                name: populatedNotification.sender.name,
                username: populatedNotification.sender.username,
                profileImage: populatedNotification.sender.profileImage
              },
              post: {
                id: populatedNotification.post._id.toString(),
                caption: populatedNotification.post.caption
              },
              createdAt: populatedNotification.createdAt.toISOString(),
              isRead: false
            });
            
            console.log('✅ Like notification emitted successfully');
          } else {
            console.log('❌ Socket.io not available for like notification');
          }
          
          // Increment unread count for recipient
          await User.findByIdAndUpdate(post.createdBy._id, {
            $inc: { unreadNotifications: 1 }
          });
        } catch (notificationError) {
          console.error('Error creating like notification:', notificationError);
        }
      }
    }

    await post.save();
    
    return alreadyLiked ? "Unliked" : "Liked";
  } catch (error) {
    console.error("Like error:", error);
    throw new Error("Something went wrong while liking the post");
  }
},

    editProfile: async (_, { id, username, name, caption, image }) => {
      const user = await User.findById(id);
      if (!user) throw new Error("User not found");
      if (name) user.name = name;
      if (username && username !== user.username) {
        // Only check username uniqueness if it's being changed
        const existingUser = await User.findOne({ username });
        if (existingUser && existingUser._id.toString() !== user._id.toString()) {
          throw new Error("Username already taken");
        }
        user.username = username;
      }
      if (caption) user.bio = caption;
      if (image) user.profileImage = await uploadToCloudinary(image);
      await user.save();
      return user;
    },

    followAndUnfollow: async (_, { id }, context) => {
      if (!context?.user?.id) throw new Error("Unauthorized");
      const reqUserId = context.user.id;
      if (reqUserId === id) throw new Error("You cannot follow yourself");

      const [currentUser, targetUser] = await Promise.all([
        User.findById(reqUserId).select('blocked following followers'), // Fetch these for existing logic
        User.findById(id).select('blocked isPrivate followers'), // Fetch isPrivate and followers
      ]);

      if (!currentUser || !targetUser) throw new Error("User not found");

      // Block guards: cannot follow if either has blocked the other
      const currentBlockedSet = new Set((currentUser.blocked || []).map(b => b.toString()))
      const targetBlockedSet = new Set((targetUser.blocked || []).map(b => b.toString()))
      if (currentBlockedSet.has(id) || targetBlockedSet.has(reqUserId)) {
        throw new Error('Follow not allowed due to blocking status'); // Changed message for clarity
      }

      const isFollowing = currentUser.following.includes(id);

      // --- START: Private Account Follow Request Logic ---
      if (targetUser.isPrivate) {
        // If target user is private
        if (isFollowing) {
          // If already following, then this is an unfollow action (even for private)
          await Promise.all([
            User.updateOne({ _id: reqUserId }, { $pull: { following: id } }),
            User.updateOne({ _id: id }, { $pull: { followers: reqUserId } }),
          ]);
          // Remove any pending follow requests if unfollowing
          await FollowRequest.deleteOne({ requester: reqUserId, recipient: id, status: 'pending' });
          console.log(`✅ Unfollowed private user ${id} and removed any pending requests.`);
          // Return target user after unfollow. Frontend needs to refresh to show correct state.
          return { ...targetUser._doc, isFollowing: false }; 
        } else {
          // Not following, and target is private: send a follow request
          const existingRequest = await FollowRequest.findOne({ requester: reqUserId, recipient: id, status: 'pending' });
          if (existingRequest) {
            throw new Error('Follow request already sent and pending.');
          }

          // Create a new follow request
          const newRequest = await FollowRequest.create({
            requester: reqUserId,
            recipient: id,
            status: 'pending',
          });
          console.log(`✅ Follow request sent to private user ${id} by ${reqUserId}`);

          // 🔔 Create notification for the recipient about the follow request
          try {
            const notification = new Notification({
              recipient: id,
              sender: reqUserId,
              type: 'follow_request', // New notification type
              message: 'wants to follow you',
              requestId: newRequest._id, // Store request ID for approval/decline
            });
            await notification.save();

            // Emit real-time notification (similar to existing follow notification)
            const io = context.req?.app?.get('io');
            if (io) {
              const recipientId = id.toString();
              const senderUserForNotif = await User.findById(reqUserId).select('name username profileImage');
              io.to(recipientId).emit('newNotification', {
                id: notification._id.toString(),
                type: 'follow_request',
                sender: {
                  id: senderUserForNotif._id.toString(),
                  name: senderUserForNotif.name,
                  username: senderUserForNotif.username,
                  profileImage: senderUserForNotif.profileImage,
                },
                message: 'wants to follow you',
                createdAt: notification.createdAt.toISOString(),
                isRead: false,
                requestId: newRequest._id.toString(),
              });
              console.log('🚀 Follow request notification emitted successfully.');
            }
            // Increment unread count for recipient
            await User.findByIdAndUpdate(id, { $inc: { unreadNotifications: 1 } });
          } catch (notificationError) {
            console.error('Error creating follow request notification:', notificationError);
          }
          // Return target user with an 'isRequested' flag for frontend UI update
          return { ...targetUser._doc, isRequested: true }; 
        }
      } else {
        // --- END: Private Account Follow Request Logic ---
        // Existing logic for public accounts
        if (isFollowing) {
          await Promise.all([
            User.updateOne({ _id: reqUserId }, { $pull: { following: id } }),
            User.updateOne({ _id: id }, { $pull: { followers: reqUserId } }),
          ]);
        } else {
          await Promise.all([
            User.updateOne({ _id: reqUserId }, { $push: { following: id } }),
            User.updateOne({ _id: id }, { $push: { followers: reqUserId } }),
          ]);

          // 🔔 Create follow notification (only for public accounts or when direct follow occurs)
          try {
            const notification = new Notification({
              recipient: id,
              sender: reqUserId,
              type: 'follow',
              message: 'started following you'
            });
            await notification.save();

            // Get populated notification data
            const populatedNotification = await Notification.findById(notification._id)
              .populate('sender', 'id name username profileImage');

            console.log('🔔 Follow notification created:', populatedNotification);

            // 🚀 EMIT REAL-TIME NOTIFICATION
            const io = context.req?.app?.get('io');
            if (io) {
              const recipientId = id.toString();
              console.log('🚀 Emitting follow notification to user:', recipientId);

              io.to(recipientId).emit('newNotification', {
                id: populatedNotification._id.toString(),
                type: 'follow',
                sender: {
                  id: populatedNotification.sender._id.toString(),
                  name: populatedNotification.sender.name,
                  username: populatedNotification.sender.username,
                  profileImage: populatedNotification.sender.profileImage
                },
                createdAt: populatedNotification.createdAt.toISOString(),
                isRead: false
              });

              console.log('✅ Follow notification emitted successfully');
            } else {
              console.log('❌ Socket.io not available for follow notification');
            }

            // Increment unread count for recipient
            await User.findByIdAndUpdate(id, {
              $inc: { unreadNotifications: 1 }
            });
          } catch (notificationError) {
            console.error('Error creating follow notification:', notificationError);
          }
        }
      }

      // Return targetUser; // Original line
      // For private accounts, we return targetUser with isRequested: true. For public, just targetUser.
      // This ensures frontend can distinguish between direct follow and follow request.
      return targetUser; 
    },

    blockUser: async (_, { targetId }, context) => {
      if (!context?.user?.id) throw new Error('Unauthorized');
      const userId = context.user.id;
      if (userId === targetId) throw new Error('Cannot block yourself');

      const [currentUser, targetUser] = await Promise.all([
        User.findById(userId),
        User.findById(targetId),
      ]);
      if (!currentUser || !targetUser) throw new Error('User not found');

      // Add to blocked list
      if (!currentUser.blocked?.some(b => b.toString() === targetId)) {
        currentUser.blocked = [...(currentUser.blocked || []), targetId];
      }

      // Auto-unfollow both ways
      currentUser.following = (currentUser.following || []).filter(fid => fid.toString() !== targetId);
      currentUser.followers = (currentUser.followers || []).filter(fid => fid.toString() !== targetId);
      targetUser.following = (targetUser.following || []).filter(fid => fid.toString() !== userId);
      targetUser.followers = (targetUser.followers || []).filter(fid => fid.toString() !== userId);

      await Promise.all([currentUser.save(), targetUser.save()]);
      return 'User blocked';
    },

    unblockUser: async (_, { targetId }, context) => {
      if (!context?.user?.id) {
        console.log('Unblock Error: Unauthorized - No user ID in context');
        throw new Error('Unauthorized');
      }
      const userId = context.user.id;
      console.log(`Unblock: Current User ID: ${userId}, Target ID: ${targetId}`);
      if (userId === targetId) {
        console.log('Unblock Error: Invalid target - Cannot unblock self');
        throw new Error('Invalid target');
      }

      const currentUser = await User.findById(userId);
      if (!currentUser) {
        console.log(`Unblock Error: User not found for ID: ${userId}`);
        throw new Error('User not found');
      }
      
      console.log('Unblock: Current blocked list BEFORE filter:', currentUser.blocked?.map(b => b.toString()));
      const before = currentUser.blocked?.length || 0;
      currentUser.blocked = (currentUser.blocked || []).filter(b => b.toString() !== targetId);
      const after = currentUser.blocked.length;
      console.log('Unblock: Current blocked list AFTER filter:', currentUser.blocked?.map(b => b.toString()));

      if (before === after) {
        console.log('Unblock: User was already unblocked or target ID not found.');
        await currentUser.save(); // Still save to persist any other pending changes if any (though unlikely here)
        return 'User was already unblocked';
      }
      try {
        await currentUser.save();
        console.log('Unblock: currentUser saved successfully.');
      } catch (saveError) {
        console.error('Unblock Error: Failed to save currentUser:', saveError);
        throw new Error('Failed to save user data after unblock');
      }
      return 'User unblocked';
    },

    markNotificationsAsRead: async (_, { userId }) => {
      try {
        // Mark all notifications as read for this user
        await Notification.updateMany(
          { recipient: userId, isRead: false },
          { isRead: true }
        );
        
        // Reset unread count to 0
        await User.findByIdAndUpdate(userId, {
          unreadNotifications: 0
        });
        
        return "Notifications marked as read";
      } catch (error) {
        console.error('Error marking notifications as read:', error);
        throw new Error('Failed to mark notifications as read');
      }
    },

    // Like a comment
    LikeComment: async (_, { userId, postId, commentId }, context) => {
      try {
        const post = await Post.findById(postId).populate('createdBy', 'id name username');
        if (!post) throw new Error("Post not found");

        const comment = post.comments.id(commentId);
        if (!comment) throw new Error("Comment not found");

        const alreadyLiked = comment.likes.some(like => like.user.toString() === userId);

        if (alreadyLiked) {
          // Unlike the comment
          comment.likes = comment.likes.filter(like => like.user.toString() !== userId);
        } else {
          // Like the comment
          comment.likes.push({ user: userId, likedAt: new Date() });
          
          // Create notification for comment owner (if not liking own comment)
          if (comment.user.toString() !== userId) {
            try {
              const notification = new Notification({
                recipient: comment.user,
                sender: userId,
                type: 'comment_like',
                message: 'liked your comment',
                post: postId,
                commentId: commentId
              });
              await notification.save();
              
              // Get populated notification data
              const populatedNotification = await Notification.findById(notification._id)
                .populate('sender', 'id name username profileImage')
                .populate('post', 'id caption imageUrl videoUrl');

              // Emit real-time notification
              const io = context.req?.app?.get('io');
              if (io) {
                const recipientId = comment.user.toString();
                io.to(recipientId).emit('newNotification', {
                  id: populatedNotification._id.toString(),
                  type: 'comment_like',
                  sender: {
                    id: populatedNotification.sender._id.toString(),
                    name: populatedNotification.sender.name,
                    username: populatedNotification.sender.username,
                    profileImage: populatedNotification.sender.profileImage
                  },
                  post: {
                    id: populatedNotification.post._id.toString(),
                    caption: populatedNotification.post.caption
                  },
                  createdAt: populatedNotification.createdAt.toISOString(),
                  isRead: false
                });
              }
              
              // Increment unread count for recipient
              await User.findByIdAndUpdate(comment.user, {
                $inc: { unreadNotifications: 1 }
              });
            } catch (notificationError) {
              console.error('Error creating comment like notification:', notificationError);
            }
          }
        }

        await post.save();
        return alreadyLiked ? "Comment unliked" : "Comment liked";
      } catch (error) {
        console.error('LikeComment error:', error);
        throw new Error('Failed to like comment');
      }
    },

    // Reply to a comment
    ReplyToComment: async (_, { userId, postId, commentId, text }, context) => {
      try {
        if (!text.trim()) throw new Error("Reply text cannot be empty");

        const post = await Post.findById(postId).populate('createdBy', 'id name username');
        if (!post) throw new Error("Post not found");

        const comment = post.comments.id(commentId);
        if (!comment) throw new Error("Comment not found");

        const newReply = {
          user: userId,
          text: text.trim(),
          repliedAt: new Date(),
          likes: []
        };

        comment.replies.push(newReply);
        await post.save();

        // Get the created reply with populated user data
        const updatedPost = await Post.findById(postId)
          .populate('comments.replies.user', 'id name username profileImage');
        
        const updatedComment = updatedPost.comments.id(commentId);
        const createdReply = updatedComment.replies[updatedComment.replies.length - 1];

        // Create notification for comment owner (if not replying to own comment)
        if (comment.user.toString() !== userId) {
          try {
            const notification = new Notification({
              recipient: comment.user,
              sender: userId,
              type: 'reply',
              message: 'replied to your comment',
              post: postId,
              commentId: commentId,
              commentText: text.trim()
            });
            await notification.save();
            
            // Get populated notification data
            const populatedNotification = await Notification.findById(notification._id)
              .populate('sender', 'id name username profileImage')
              .populate('post', 'id caption imageUrl videoUrl');

            // Emit real-time notification
            const io = context.req?.app?.get('io');
            if (io) {
              const recipientId = comment.user.toString();
              io.to(recipientId).emit('newNotification', {
                id: populatedNotification._id.toString(),
                type: 'reply',
                sender: {
                  id: populatedNotification.sender._id.toString(),
                  name: populatedNotification.sender.name,
                  username: populatedNotification.sender.username,
                  profileImage: populatedNotification.sender.profileImage
                },
                post: {
                  id: populatedNotification.post._id.toString(),
                  caption: populatedNotification.post.caption
                },
                commentId: commentId,
                commentText: text.trim(),
                createdAt: populatedNotification.createdAt.toISOString(),
                isRead: false
              });
            }
            
            // Increment unread count for recipient
            await User.findByIdAndUpdate(comment.user, {
              $inc: { unreadNotifications: 1 }
            });
          } catch (notificationError) {
            console.error('Error creating reply notification:', notificationError);
          }
        }

        return {
          ...createdReply._doc,
          id: createdReply._id.toString(),
          user: createdReply.user
        };
      } catch (error) {
        console.error('ReplyToComment error:', error);
        throw new Error('Failed to reply to comment');
      }
    },

    // Delete a reply
    DeleteReply: async (_, { userId, postId, commentId, replyId }) => {
      try {
        const post = await Post.findById(postId);
        if (!post) throw new Error("Post not found");

        const comment = post.comments.id(commentId);
        if (!comment) throw new Error("Comment not found");

        const reply = comment.replies.id(replyId);
        if (!reply) throw new Error("Reply not found");

        // Check if user owns the reply
        if (reply.user.toString() !== userId) {
          throw new Error("You can only delete your own replies");
        }

        comment.replies.pull(replyId);
        await post.save();

        // Return updated comment with populated data
        const updatedPost = await Post.findById(postId)
          .populate('comments.user', 'id name username profileImage')
          .populate('comments.likes.user', 'id name username profileImage')
          .populate('comments.replies.user', 'id name username profileImage')
          .populate('comments.replies.likes.user', 'id name username profileImage');

        const updatedComment = updatedPost.comments.id(commentId);
        
        return {
          ...updatedComment._doc,
          id: updatedComment._id.toString(),
          user: updatedComment.user,
          likes: updatedComment.likes.map(like => ({
            ...like._doc,
            user: like.user
          })),
          replies: updatedComment.replies.map(reply => ({
            ...reply._doc,
            id: reply._id.toString(),
            user: reply.user,
            likes: reply.likes.map(replyLike => ({
              ...replyLike._doc,
              user: replyLike.user
            }))
          }))
        };
      } catch (error) {
        console.error('DeleteReply error:', error);
        throw new Error('Failed to delete reply');
      }
    },

    // Delete a comment
    DeleteComment: async (_, { userId, postId, commentId }) => {
      try {
        const post = await Post.findById(postId);
        if (!post) throw new Error("Post not found");

        const comment = post.comments.id(commentId);
        if (!comment) throw new Error("Comment not found");

        // Check if user owns the comment or owns the post
        if (comment.user.toString() !== userId && post.createdBy.toString() !== userId) {
          throw new Error("You can only delete your own comments or comments on your posts");
        }

        post.comments.pull(commentId);
        await post.save();

        return "Comment deleted successfully";
      } catch (error) {
        console.error('DeleteComment error:', error);
        throw new Error('Failed to delete comment');
      }
    },

    // Like a reply
    LikeReply: async (_, { userId, postId, commentId, replyId }, context) => {
      try {
        const post = await Post.findById(postId);
        if (!post) throw new Error("Post not found");

        const comment = post.comments.id(commentId);
        if (!comment) throw new Error("Comment not found");

        const reply = comment.replies.id(replyId);
        if (!reply) throw new Error("Reply not found");

        const alreadyLiked = reply.likes.some(like => like.user.toString() === userId);

        if (alreadyLiked) {
          // Unlike the reply
          reply.likes = reply.likes.filter(like => like.user.toString() !== userId);
        } else {
          // Like the reply
          reply.likes.push({ user: userId, likedAt: new Date() });
          
          // Create notification for reply owner (if not liking own reply)
          if (reply.user.toString() !== userId) {
            try {
              const notification = new Notification({
                recipient: reply.user,
                sender: userId,
                type: 'reply_like',
                message: 'liked your reply',
                post: postId,
                commentId: commentId
              });
              await notification.save();
              
              // Get populated notification data
              const populatedNotification = await Notification.findById(notification._id)
                .populate('sender', 'id name username profileImage')
                .populate('post', 'id caption imageUrl videoUrl');

              // Emit real-time notification
              const io = context.req?.app?.get('io');
              if (io) {
                const recipientId = reply.user.toString();
                io.to(recipientId).emit('newNotification', {
                  id: populatedNotification._id.toString(),
                  type: 'reply_like',
                  sender: {
                    id: populatedNotification.sender._id.toString(),
                    name: populatedNotification.sender.name,
                    username: populatedNotification.sender.username,
                    profileImage: populatedNotification.sender.profileImage
                  },
                  post: {
                    id: populatedNotification.post._id.toString(),
                    caption: populatedNotification.post.caption
                  },
                  createdAt: populatedNotification.createdAt.toISOString(),
                  isRead: false
                });
              }
              
              // Increment unread count for recipient
              await User.findByIdAndUpdate(reply.user, {
                $inc: { unreadNotifications: 1 }
              });
            } catch (notificationError) {
              console.error('Error creating reply like notification:', notificationError);
            }
          }
        }

        await post.save();
        return alreadyLiked ? "Reply unliked" : "Reply liked";
      } catch (error) {
        console.error('LikeReply error:', error);
        throw new Error('Failed to like reply');
      }
    },

    // --- START: Follow Request Mutations ---
    acceptFollowRequest: async (_, { requestId }, context) => {
      if (!context?.user?.id) throw new Error('Unauthorized');
      const recipientId = context.user.id; // The user who is accepting the request

      const followRequest = await FollowRequest.findOne({ _id: requestId, recipient: recipientId, status: 'pending' });

      if (!followRequest) {
        throw new Error('Follow request not found or already processed.');
      }

      const requesterId = followRequest.requester; // The user who sent the request

      // Add to followers/following lists
      await Promise.all([
        User.updateOne({ _id: recipientId }, { $push: { followers: requesterId } }),
        User.updateOne({ _id: requesterId }, { $push: { following: recipientId } }),
      ]);

      // Update the request status
      followRequest.status = 'accepted';
      await followRequest.save();

      // Delete the original follow request notification
      await Notification.deleteOne({ requestId: requestId, type: 'follow_request' });

      // Create a new notification for the requester (request accepted)
      try {
        const notification = new Notification({
          recipient: requesterId,
          sender: recipientId,
          type: 'follow_accepted', // New notification type
          message: 'accepted your follow request',
          requestId: requestId, // Link back to the accepted request
        });
        await notification.save();

        // Emit real-time notification
        const io = context.req?.app?.get('io');
        if (io) {
          const recipientUserForNotif = await User.findById(recipientId).select('name username profileImage');
          io.to(requesterId.toString()).emit('newNotification', {
            id: notification._id.toString(),
            type: 'follow_accepted',
            sender: {
              id: recipientUserForNotif._id.toString(),
              name: recipientUserForNotif.name,
              username: recipientUserForNotif.username,
              profileImage: recipientUserForNotif.profileImage,
            },
            message: 'accepted your follow request',
            createdAt: notification.createdAt.toISOString(),
            isRead: false,
          });
          console.log('🚀 Follow accepted notification emitted successfully.');
        }
        await User.findByIdAndUpdate(requesterId, { $inc: { unreadNotifications: 1 } });
      } catch (notificationError) {
        console.error('Error creating follow accepted notification:', notificationError);
      }

      return 'Follow request accepted.';
    },

    declineFollowRequest: async (_, { requestId }, context) => {
      if (!context?.user?.id) throw new Error('Unauthorized');
      const recipientId = context.user.id; // The user who is declining the request

      const followRequest = await FollowRequest.findOne({ _id: requestId, recipient: recipientId, status: 'pending' });

      if (!followRequest) {
        throw new Error('Follow request not found or already processed.');
      }

      const requesterId = followRequest.requester; // The user who sent the request

      // Delete the request (or update status to declined)
      await followRequest.deleteOne(); // Or followRequest.status = 'declined'; await followRequest.save();

      // Delete the original follow request notification
      await Notification.deleteOne({ requestId: requestId, type: 'follow_request' });

      // Create a new notification for the requester (request declined)
      try {
        const notification = new Notification({
          recipient: requesterId,
          sender: recipientId,
          type: 'follow_declined', // New notification type
          message: 'declined your follow request',
          requestId: requestId, // Link back to the declined request (optional)
        });
        await notification.save();

        // Emit real-time notification
        const io = context.req?.app?.get('io');
        if (io) {
          const recipientUserForNotif = await User.findById(recipientId).select('name username profileImage');
          io.to(requesterId.toString()).emit('newNotification', {
            id: notification._id.toString(),
            type: 'follow_declined',
            sender: {
              id: recipientUserForNotif._id.toString(),
              name: recipientUserForNotif.name,
              username: recipientUserForNotif.username,
              profileImage: recipientUserForNotif.profileImage,
            },
            message: 'declined your follow request',
            createdAt: notification.createdAt.toISOString(),
            isRead: false,
          });
          console.log('🚀 Follow declined notification emitted successfully.');
        }
        await User.findByIdAndUpdate(requesterId, { $inc: { unreadNotifications: 1 } });
      } catch (notificationError) {
        console.error('Error creating follow declined notification:', notificationError);
      }

      return 'Follow request declined.';
    },
    // --- END: Follow Request Mutations ---

  },

  // ✅ NEWLY ADDED: Follower/Following Resolvers
  User: {
    id: (parent) => parent._id || parent.id,
    name: (parent) => parent.name || parent.username || "Unknown User",
    username: (parent) => parent.username || "unknown",
    email: (parent) => parent.email || "",
    followers: async (parent) => {
      const user = await User.findById(parent._id || parent.id).populate("followers");
      return user ? user.followers : [];
    },
    following: async (parent) => {
      const user = await User.findById(parent._id || parent.id).populate("following");
      return user ? user.following : [];
    },
    blocked: async (parent) => {
      const user = await User.findById(parent._id || parent.id).populate('blocked');
      return user ? user.blocked : [];
    },
  },

  // ✅ NEWLY ADDED: Post Resolvers for likes and comments
  Post: {
    id: (parent) => parent._id.toString(), // Convert MongoDB _id (Buffer) to String for GraphQL ID type
    likes: async (parent) => {
      if (parent.likes) {
        return parent.likes;
      }
      return [];
    },
    comments: async (parent) => {
      if (parent.comments) {
        return parent.comments;
      }
      return [];
    },
  },

  Like: {
    user: async (parent) => {
      if (parent.user && typeof parent.user === 'object') {
        return parent.user;
      }
      return null;
    },
    likedAt: (parent) => parent.likedAt,
  },

  Comment: {
    id: (parent) => parent._id || parent.id,
    user: async (parent) => {
      if (parent.user && typeof parent.user === 'object') {
        return parent.user;
      }
      return null;
    },
    commentedAt: (parent) => parent.commentedAt,
    likes: (parent) => parent.likes || [],
    replies: (parent) => parent.replies || [],
  },

  Reply: {
    id: (parent) => parent._id || parent.id,
    user: async (parent) => {
      if (parent.user && typeof parent.user === 'object') {
        return parent.user;
      }
      return null;
    },
    repliedAt: (parent) => parent.repliedAt,
    likes: (parent) => parent.likes || [],
  }
}

module.exports = resolvers;
